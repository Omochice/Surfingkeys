import { Result } from "@praha/byethrow";
import { domApiError } from "@sk/common/result";
import * as v from "valibot";

import { createBookmarkHandlers } from "./bookmarks";
import type { BrowserAdapter } from "./browserAdapter";
import { createGistHandlers } from "./gist";
import { createHistoryHandlers } from "./history";
import { LOG } from "./log";
import type { MessageHandler } from "./messageHandler";
import { request } from "./request";
import { loadSession } from "./session";
import { createSettings, type BackgroundConf } from "./settings";
import { createTabs } from "./tabs";

// Every runtime message carries an `action` to dispatch on (set by the
// content-script senders); `needResponse` flags whether the sender awaits.
const messageEnvelopeSchema = v.object({
  action: v.string(),
  needResponse: v.optional(v.boolean()),
});

// Request payloads for the standalone background handlers cross the
// chrome.runtime boundary, so each is validated before its fields are used.
const setIconSchema = v.object({ status: v.optional(v.string()) });
const requestSchema = v.object({
  url: v.string(),
  headers: v.optional(v.record(v.string(), v.string())),
  data: v.optional(v.string()),
});
const urlSchema = v.object({ url: v.string() });
const closeDownloadsShelfSchema = v.object({ clearHistory: v.optional(v.boolean()) });
const downloadSchema = v.object({
  url: v.string(),
  filename: v.optional(v.string()),
  saveAs: v.optional(v.boolean()),
});
const removeURLSchema = v.object({ uid: v.union([v.string(), v.array(v.string())]) });
const textSchema = v.object({ text: v.string() });
const downloadSortableKeys = [
  "url",
  "bytesReceived",
  "danger",
  "finalUrl",
  "totalBytes",
  "filename",
  "paused",
  "state",
  "mime",
  "startTime",
  "endTime",
  "exists",
] as const;
const downloadOrderKeys = [
  ...downloadSortableKeys,
  ...downloadSortableKeys.map((key) => `-${key}` as const),
];
const getDownloadsSchema = v.object({
  query: v.optional(
    v.object({
      query: v.optional(v.array(v.string())),
      state: v.optional(v.picklist(["in_progress", "interrupted", "complete"])),
      paused: v.optional(v.boolean()),
      urlRegex: v.optional(v.string()),
      filenameRegex: v.optional(v.string()),
      limit: v.optional(v.number()),
      orderBy: v.optional(v.array(v.picklist(downloadOrderKeys))),
    }),
  ),
});
const localDataSchema = v.object({
  data: v.union([v.array(v.string()), v.string(), v.record(v.string(), v.unknown())]),
});

/**
 * Boot the background: build the message-handler registry and attach it to the runtime listeners.
 * `extraHandlers` are merged before the built-ins, so a built-in action always wins.
 */
function start(browser: BrowserAdapter, extraHandlers?: Record<string, MessageHandler>): void {
  const handlers: Record<string, MessageHandler> = { ...extraHandlers };

  const isMV3 = chrome.runtime.getManifest().manifest_version === 3;

  const conf: BackgroundConf = {
    focusAfterClosed: "right",
    tabsMRUOrder: true,
    newTabPosition: "default",
    showTabIndices: false,
    interceptedErrors: [],
  };
  const confRestored = loadSession("snippetConf", v.record(v.string(), v.unknown())).then(
    (saved) => {
      Object.assign(conf, saved);
    },
  );

  function handleMessage(
    rawMessage: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ) {
    const envelope = v.safeParse(messageEnvelopeSchema, rawMessage);
    const handler =
      envelope.success && Object.hasOwn(handlers, envelope.output.action)
        ? handlers[envelope.output.action]
        : undefined;
    if (!handler || !envelope.success) {
      LOG("log", "[unexpected runtime message]", rawMessage);
      return undefined;
    }
    const result = handler(rawMessage, sender, sendResponse);
    // Asynchronous handlers resolve to the response value; bridge it to
    // sendResponse and keep the channel open, settling even on rejection so a
    // throwing handler never hangs the sender.
    if (result instanceof Promise) {
      if (!envelope.output.needResponse) {
        void result.catch(() => {});
        return undefined;
      }
      void result.then(
        (value) => sendResponse(value),
        (error) => sendResponse({ error: String(error) }),
      );
      return true;
    }
    if (envelope.output.needResponse && result) {
      sendResponse(result);
    }
    return undefined;
  }
  chrome.runtime.onMessage.addListener(handleMessage);
  if (isMV3) {
    // Relying on the manifest version alone would throw in Firefox, which leaves the event
    // undefined without the userScripts permission, and no message would ever be answered.
    chrome.runtime.onUserScriptMessage?.addListener(handleMessage);
    chrome.runtime.onInstalled.addListener(() => {
      if (chrome.userScripts?.configureWorld == null) {
        return;
      }
      chrome.userScripts.configureWorld({
        csp: "script-src 'self' 'unsafe-eval'",
        messaging: true,
      });
    });
  }

  const tabs = createTabs({ conf, confRestored, browser, handlers });
  Object.assign(handlers, tabs.handlers);

  const settings = createSettings({
    conf,
    confRestored,
    browser,
    sendTabMessage: tabs.sendTabMessage,
    tabMessages: tabs.tabMessages,
    setScrollPos: tabs.setScrollPos,
    handlers,
    newTabUrl: tabs.newTabUrl,
    quit: quit,
  });
  Object.assign(handlers, settings.handlers);

  Object.assign(handlers, createBookmarkHandlers());
  Object.assign(handlers, createHistoryHandlers(browser, tabs.filterByTitleOrUrl));
  Object.assign(handlers, createGistHandlers());

  handlers["setSurfingkeysIcon"] = (message: unknown, sender?: chrome.runtime.MessageSender) => {
    const { status } = v.parse(setIconSchema, message);
    let icon = "icons/48.png";
    if (status === "disabled") {
      icon = "icons/48-x.png";
    } else if (status === "lurking") {
      icon = "icons/48-l.png";
    }
    const browserAction = isMV3 ? chrome.action : chrome.browserAction;
    browserAction.setIcon({
      path: icon,
      tabId: sender?.tab?.id,
    });
  };
  handlers["request"] = async (message: unknown) => {
    const { url, headers, data } = v.parse(requestSchema, message);
    const r = await request(url, headers, data);
    return Result.isSuccess(r) ? { text: r.value } : { error: String(r.error.cause) };
  };
  handlers["requestImage"] = async (message: unknown) => {
    const { url } = v.parse(urlSchema, message);
    const r = await Result.try({
      try: async () => {
        const res = await fetch(url, { method: "GET" });
        const img = await createImageBitmap(await res.blob());
        const canvas = new OffscreenCanvas(img.width, img.height);
        canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
        const outBlob = await canvas.convertToBlob();
        return await new Promise<string | ArrayBuffer | null>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = (e) => resolve(e.target!.result);
          // `readAsDataURL` reports failures via `onerror`/`onabort`. Without
          // rejecting here the promise (and the awaiting `Result.try`) would
          // stay pending forever, hanging the background response and leaking.
          // `fr.error` is null on abort and may be null on error, so fall back
          // to an Error rather than rejecting with null.
          reader.onerror = () =>
            reject(reader.error ?? new Error("FileReader failed to read blob"));
          reader.onabort = () => reject(reader.error ?? new Error("FileReader read aborted"));
          reader.readAsDataURL(outBlob);
        });
      },
      catch: (cause) => domApiError("requestImage", cause),
    });
    return { text: Result.isSuccess(r) ? r.value : "" };
  };
  async function quit() {
    const windows = await chrome.windows.getAll({ populate: false });
    windows.forEach((w) => {
      chrome.windows.remove(w.id!);
    });
  }
  handlers["quit"] = () => {
    void quit();
  };
  handlers["closeDownloadsShelf"] = (message: unknown) => {
    const { clearHistory } = v.parse(closeDownloadsShelfSchema, message);
    if (clearHistory) {
      chrome.downloads.erase({ urlRegex: ".*" });
    } else {
      chrome.downloads.setShelfEnabled(false);
      chrome.downloads.setShelfEnabled(true);
    }
  };
  handlers["getDownloads"] = async (message: unknown) => {
    const { query } = v.parse(getDownloadsSchema, message);
    const downloads = await chrome.downloads.search(query ?? {});
    return { downloads };
  };
  handlers["download"] = (message: unknown) => {
    const { url, filename, saveAs } = v.parse(downloadSchema, message);
    chrome.downloads.download({ url, filename, saveAs });
  };
  async function removeURL(uid: string): Promise<void> {
    const type = uid[0];
    uid = uid.slice(1);
    if (type === "B") {
      await chrome.bookmarks.remove(uid);
    } else if (type === "H") {
      await chrome.history.deleteUrl({ url: uid });
    } else if (type === "T") {
      const parts = uid.split(":").map((u) => {
        return Number.parseInt(u);
      });
      await chrome.windows.update(parts[0]!, {
        focused: true,
      });
      await chrome.tabs.remove(parts[1]!);
    }
  }
  async function removeMarks(names: string[]): Promise<void> {
    if (names.length === 0) {
      return;
    }
    const data = await settings.loadSettings("marks");
    const marks = v.parse(v.record(v.string(), v.record(v.string(), v.unknown())), data["marks"]);
    for (const name of names) {
      delete marks[name];
    }
    await settings.updateAndPostSettings({ marks });
  }
  handlers["removeURL"] = async (message: unknown) => {
    const { uid } = v.parse(removeURLSchema, message);
    const uids = typeof uid === "string" ? [uid] : uid;
    // Marks share one storage key, so removing them in parallel would restore each other's deletions.
    const markNames = uids.filter((u) => u.startsWith("M")).map((u) => u.slice(1));
    const others = uids.filter((u) => !u.startsWith("M"));
    await Promise.all([removeMarks(markNames), ...others.map((u) => removeURL(u))]);
    return { response: "Done" };
  };
  handlers["localData"] = async (message: unknown) => {
    const { data } = v.parse(localDataSchema, message);
    if (typeof data === "object" && !Array.isArray(data)) {
      // Local rather than sync: frequently updated keys such as lastKeys would breach
      // chrome.storage.sync.MAX_WRITE_OPERATIONS_PER_MINUTE.
      void chrome.storage.local.set(data);
      void settings.broadcastSettings(data);
      return undefined;
    }
    const result = await chrome.storage.local.get(data);
    return { data: result };
  };
  handlers["captureVisibleTab"] = async () => {
    const dataUrl = await chrome.tabs.captureVisibleTab({ format: "png" });
    return { dataUrl };
  };
  handlers["getCaptureSize"] = async () => {
    const dataUrl = await chrome.tabs.captureVisibleTab({ format: "png" });
    const response = await fetch(dataUrl);
    const blob = await response.blob();
    const img = await createImageBitmap(blob);
    const size = { width: img.width, height: img.height };
    img.close();
    return size;
  };
  handlers["openIncognito"] = (message: unknown) => {
    const { url } = v.parse(urlSchema, message);
    chrome.windows.create({ url, incognito: true });
  };

  handlers["writeClipboard"] = (message: unknown) => {
    const { text } = v.parse(textSchema, message);
    navigator.clipboard.writeText(text);
  };
  const containerHandler = browser.getContainerName(handlers);
  if (containerHandler) {
    handlers["getContainerName"] = containerHandler;
  }
}

export { start };
