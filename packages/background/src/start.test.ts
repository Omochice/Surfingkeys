import { Result } from "@praha/byethrow";
import { httpError } from "@sk/common/result";
import { expectDefined, flush, storageGetStub } from "@sk/test-support/helpers";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MessageHandler } from "./messageHandler";
import { start } from "./start";

// The Gist closure and every message handler reach the network through the
// request module; mock it so failure branches are reachable without a real
// fetch.
const { mockRequest } = vi.hoisted(() => ({ mockRequest: vi.fn() }));
vi.mock("./request.js", () => ({ request: mockRequest }));

const g = globalThis as unknown as { chrome: any };
const realChrome = g.chrome;

afterEach(() => {
  g.chrome = realChrome;
  mockRequest.mockReset();
});

/**
 * `start` touches many `chrome.*` namespaces at boot (tabs, windows, sessions, userScripts, ...),
 * mostly to register event listeners. A deep proxy returns a noop for every leaf access so the boot
 * path never throws on a missing API, keeping the harness focused on the handler under test rather
 * than a full chrome mock.
 */
function deepNoop(): any {
  const fn = () => deepNoop();
  return new Proxy(fn, {
    get(_t, prop) {
      // Returning a proxy for `then` would make this stub a thenable, so any
      // `await`/`Promise.resolve` touching a chrome.* path would recurse or
      // hang; keep it non-thenable.
      if (prop === "then") return undefined;
      if (prop === "manifest_version") return 2;
      return deepNoop();
    },
    apply() {
      return deepNoop();
    },
  });
}

function bootDispatch(): MessageHandler {
  return bootWith({});
}

const gistsFail = () => Result.fail(httpError("https://api.github.com/gists", "boom", 500));

describe("start — initGist", () => {
  it("still settles the response when the initial gist request fails", async () => {
    mockRequest.mockResolvedValue(gistsFail());
    const dispatch = bootDispatch();
    const sendResponse = vi.fn();

    dispatch(
      { action: "initGist", token: "tok-init-fail", needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({ gist: "" });
  });

  it("still settles the response when the gist-creation request fails", async () => {
    // First request lists gists successfully (none match), forcing the inner
    // creation request, which then fails.
    mockRequest.mockResolvedValueOnce(Result.succeed("[]")).mockResolvedValueOnce(gistsFail());
    const dispatch = bootDispatch();
    const sendResponse = vi.fn();

    dispatch(
      { action: "initGist", token: "tok-create-fail", needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({ gist: "" });
  });

  it("still settles the response when the initial gist list is malformed JSON", async () => {
    mockRequest.mockResolvedValue(Result.succeed("not-json"));
    const dispatch = bootDispatch();
    const sendResponse = vi.fn();

    dispatch(
      { action: "initGist", token: "tok-init-bad-json", needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({ gist: "" });
  });

  it("still settles the response when the gist-creation response is malformed JSON", async () => {
    mockRequest
      .mockResolvedValueOnce(Result.succeed("[]"))
      .mockResolvedValueOnce(Result.succeed("not-json"));
    const dispatch = bootDispatch();
    const sendResponse = vi.fn();

    dispatch(
      { action: "initGist", token: "tok-create-bad-json", needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({ gist: "" });
  });

  it("still settles the response when the gist-creation response lacks an id", async () => {
    // Well-formed JSON whose shape does not match the schema (no `id`): valibot
    // rejects it just like a parse failure, so the sender still settles.
    mockRequest
      .mockResolvedValueOnce(Result.succeed("[]"))
      .mockResolvedValueOnce(Result.succeed(JSON.stringify({ url: "https://example" })));
    const dispatch = bootDispatch();
    const sendResponse = vi.fn();

    dispatch(
      { action: "initGist", token: "tok-create-bad-shape", needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({ gist: "" });
  });
});

/**
 * Drives a successful `initGist` so the shared Gist closure holds a non-empty `cachedGist`, a
 * precondition for the comment handlers to proceed past their "call initGist first" guard. Returns
 * once the gist id is set.
 */
async function primeGist(dispatch: MessageHandler, token: string): Promise<void> {
  // A matching gist already exists, so no creation request is issued.
  mockRequest.mockResolvedValueOnce(
    Result.succeed(
      JSON.stringify([{ description: "cloudboard", files: { cloudboard: {} }, id: "gist-id" }]),
    ),
  );
  const ready = vi.fn();
  dispatch({ action: "initGist", token, needResponse: true }, { tab: { id: 1 } }, ready);
  await vi.waitFor(() => expect(ready).toHaveBeenCalled());
  mockRequest.mockReset();
}

describe("start — readComment", () => {
  it("still settles the response when listing comments fails", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-read-list-fail");
    mockRequest.mockResolvedValue(gistsFail());
    const sendResponse = vi.fn();

    dispatch(
      { action: "readComment", index: 0, needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({ status: 1 });
  });

  it("still settles the response when reading a known comment fails", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-read-read-fail");
    mockRequest
      .mockResolvedValueOnce(Result.succeed(JSON.stringify([{ id: "c1" }])))
      .mockResolvedValueOnce(gistsFail());
    const sendResponse = vi.fn();

    dispatch(
      { action: "readComment", index: 0, needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({ status: 1 });
  });

  it("accepts numeric comment ids from the GitHub API when listing comments", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-read-numeric-id");
    // GitHub returns gist comment ids as integers, so the list schema must
    // accept numbers; otherwise validation fails and readComment hits the
    // "malformed gist comment list response" error instead of using the list.
    // A large index forces the list path regardless of the shared cache, and
    // "Register not exists!" only occurs once the list has validated.
    mockRequest.mockResolvedValue(Result.succeed(JSON.stringify([{ id: 123 }])));
    const sendResponse = vi.fn();

    dispatch(
      { action: "readComment", index: 1000, needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({
      status: 1,
      content: "Register not exists!",
    });
  });

  it("still settles the response when the comment list is malformed JSON", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-read-list-bad-json");
    mockRequest.mockResolvedValue(Result.succeed("not-json"));
    const sendResponse = vi.fn();

    dispatch(
      { action: "readComment", index: 0, needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({ status: 1 });
  });

  it("still settles the response when the comment list entries lack an id", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-read-list-bad-shape");
    // Well-formed array whose entries miss the consumed `id` field; valibot
    // rejects it so the handler reports failure instead of mapping to undefined.
    mockRequest.mockResolvedValue(Result.succeed(JSON.stringify([{ body: "x" }])));
    const sendResponse = vi.fn();

    dispatch(
      { action: "readComment", index: 0, needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({ status: 1 });
  });
});

describe("start — editComment", () => {
  it("still settles the response when listing comments fails", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-edit-list-fail");
    mockRequest.mockResolvedValue(gistsFail());
    const sendResponse = vi.fn();

    dispatch(
      { action: "editComment", index: 0, content: "x", needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toHaveProperty("gistResp");
  });

  it("still settles the response when writing a known comment fails", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-edit-write-fail");
    mockRequest
      .mockResolvedValueOnce(Result.succeed(JSON.stringify([{ id: "c1" }])))
      .mockResolvedValueOnce(gistsFail());
    const sendResponse = vi.fn();

    dispatch(
      { action: "editComment", index: 0, content: "x", needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toHaveProperty("gistResp");
  });
});

describe("start — requestImage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * Stubs the OffscreenCanvas pipeline so the handler reaches a `FileReader` whose `readAsDataURL`
   * fires the event named by `settleVia`, exercising the error/abort paths the handler must now
   * reject on instead of hanging.
   */
  function stubImagePipeline(
    settleVia: "onerror" | "onabort",
    readerError: unknown = new DOMException("read failed"),
  ): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ blob: async () => new Blob() })),
    );
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 1, height: 1 })),
    );
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext() {
          return { drawImage: () => {} };
        }
        convertToBlob() {
          return Promise.resolve(new Blob());
        }
      },
    );
    vi.stubGlobal(
      "FileReader",
      class {
        onload: ((e: any) => void) | null = null;
        onerror: ((e: any) => void) | null = null;
        onabort: ((e: any) => void) | null = null;
        error: unknown = readerError;
        readAsDataURL() {
          this[settleVia]?.({ target: this });
        }
      },
    );
  }

  it.each(["onerror", "onabort"] as const)(
    "settles with an empty text when the FileReader fires %s",
    async (settleVia) => {
      stubImagePipeline(settleVia);
      const dispatch = bootDispatch();
      const sendResponse = vi.fn();

      dispatch(
        { action: "requestImage", url: "https://example.com/x.png", needResponse: true },
        { tab: { id: 1 } },
        sendResponse,
      );

      await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
      expect(sendResponse.mock.calls.at(-1)?.[0]).toEqual({ text: "" });
    },
  );

  it("settles with an empty text when the FileReader error is null", async () => {
    stubImagePipeline("onerror", null);
    const dispatch = bootDispatch();
    const sendResponse = vi.fn();

    dispatch(
      { action: "requestImage", url: "https://example.com/x.png", needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toEqual({ text: "" });
  });
});

/**
 * Boots `start` with a chrome stub whose listed namespaces are the supplied recording mocks (every
 * other chrome.* access falls back to the deep noop), and returns the captured dispatcher. Lets a
 * test assert the chrome API a message handler delegates to.
 */
function bootWith(
  namespaces: Record<string, any>,
  extraHandlers?: Record<string, MessageHandler>,
  browserOverrides?: Partial<Parameters<typeof start>[0]>,
): MessageHandler {
  let dispatch: MessageHandler | undefined;
  const base = deepNoop();
  g.chrome = new Proxy(base, {
    get(_t, prop) {
      if (prop === "runtime") {
        return {
          getManifest: () => ({ version: "0.0.0", manifest_version: 2 }),
          onMessage: {
            addListener: (fn: MessageHandler) => (dispatch = fn),
            removeListener: () => {},
          },
          ...namespaces["runtime"],
        };
      }
      if (typeof prop === "string" && prop in namespaces) {
        const ns = namespaces[prop];
        // Fall back to the deep noop for namespace members the test did not
        // stub, so boot-time wiring (e.g. chrome.tabs.onRemoved) still works.
        return new Proxy(ns, {
          get(_n, key) {
            if (typeof key === "string" && key in ns) return ns[key];
            return base[key];
          },
        });
      }
      return base[prop];
    },
  });
  const browser = {
    getContainerName: () => () => {},
    setNewTabUrl: () => "about:newtab",
    loadRawSettings: async (_keys: unknown, defaults?: Record<string, unknown>) => ({
      ...defaults,
      ...(await g.chrome.storage.local.get(null)),
    }),
    detectTabTitleChange: false,
    getLatestHistoryItem: () => Promise.resolve([]),
    ...browserOverrides,
  };
  start(browser, extraHandlers);
  expectDefined(dispatch);
  return dispatch;
}

/** A session storage area that clones what goes in and out, as the browser does. */
function sessionArea(items: Record<string, unknown> = {}) {
  const stored = structuredClone(items);
  return {
    stored,
    get: vi.fn((_keys?: unknown) => Promise.resolve(structuredClone(stored))),
    set: vi.fn((diff: Record<string, unknown>) => {
      Object.assign(stored, structuredClone(diff));
      return Promise.resolve();
    }),
  };
}

/** Delays the answer to `session.get` until the returned function is called. */
function holdSessionGet(session: ReturnType<typeof sessionArea>): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  const items = structuredClone(session.stored);
  session.get.mockImplementation(() => promise.then(() => items));
  return resolve;
}

describe("start — tab settings of the snippet across a worker restart", () => {
  const updateSettings = (settings: Record<string, unknown>, completed = true) => ({
    action: "updateSettings",
    scope: "snippets",
    settings,
    completed,
  });
  const tabs = [1, 2, 3].map((id) => ({ id, index: id - 1, windowId: 1 }));

  /** The storage and the registered snippet, which outlive a worker. */
  function browserState(snippetConf?: Record<string, unknown>) {
    const local = sessionArea({ showAdvanced: true, snippets: "settings.showTabIndices = true;" });
    const session = sessionArea(snippetConf && { snippetConf });
    let scripts = [{ id: "settingsSnippets" }];
    const clear = async () => {
      for (const key of Object.keys(local.stored)) {
        delete local.stored[key];
      }
    };
    return {
      storage: { local: { ...local, clear }, sync: { ...sessionArea(), clear }, session },
      userScripts: {
        getScripts: async () => scripts,
        unregister: async () => {
          scripts = [];
        },
      },
      tabs: { query: async () => [] },
    };
  }

  it("still focuses the left tab after closing one", async () => {
    const update = vi.fn();
    const chromeApis = {
      ...browserState(),
      tabs: { query: async () => tabs, remove: async () => {}, update },
    };
    bootWith(chromeApis)(updateSettings({ focusAfterClosed: "left" }), {}, vi.fn());
    await flush();

    bootWith(chromeApis)({ action: "closeTab", repeats: 1 }, { tab: tabs[1] }, vi.fn());
    await flush();

    expect(update).toHaveBeenCalledWith(1, { active: true });
  });

  it("applies the restored values to a message that arrives before they are read", async () => {
    const session = sessionArea({ snippetConf: { showTabIndices: true, newTabPosition: "first" } });
    const release = holdSessionGet(session);
    const create = vi.fn(async () => ({}));
    const dispatch = bootWith({ storage: { session }, tabs: { create } });
    const sendResponse = vi.fn();
    const link = { action: "openLink", url: "https://example.com", tab: { tabbed: true } };
    const page = { action: "tabURLAccessed", url: "https://example.com", title: "" };
    dispatch(link, { tab: tabs[1], frameId: 0 }, vi.fn());
    dispatch({ ...page, needResponse: true }, { tab: tabs[1] }, sendResponse);
    await flush();
    release();
    await flush();

    expect(create).toHaveBeenCalledWith(expect.objectContaining({ index: 0 }));
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({ index: 2 }));
  });

  async function titleIndex(dispatch: MessageHandler): Promise<unknown> {
    const sendResponse = vi.fn();
    const page = { action: "tabURLAccessed", url: "https://example.com", title: "" };
    dispatch({ ...page, needResponse: true }, { tab: tabs[1] }, sendResponse);
    await flush();
    return sendResponse.mock.calls[0]?.[0].index;
  }

  it("returns to the default of a setting that the report of a page lacks", async () => {
    const chromeApis = browserState();
    const dispatch = bootWith(chromeApis);
    dispatch(updateSettings({ showTabIndices: true }), {}, vi.fn());
    dispatch(updateSettings({ focusAfterClosed: "left" }), {}, vi.fn());
    await flush();

    expect(await titleIndex(dispatch)).toBe(0);
    expect(await titleIndex(bootWith(chromeApis))).toBe(0);
    expect(chromeApis.storage.session.stored["snippetConf"]).toMatchObject({
      focusAfterClosed: "left",
      showTabIndices: false,
    });
  });

  it("keeps the values that a snippet stopped by an error did not reach", async () => {
    const chromeApis = browserState({ showTabIndices: true });
    const dispatch = bootWith(chromeApis);
    dispatch(updateSettings({ focusAfterClosed: "left" }, false), {}, vi.fn());
    await flush();

    expect(await titleIndex(dispatch)).toBe(2);
    expect(chromeApis.storage.session.stored["snippetConf"]).toMatchObject({
      focusAfterClosed: "left",
      showTabIndices: true,
    });
  });

  it("replaces the saved values with a report that arrives before they are read", async () => {
    const chromeApis = browserState({ showTabIndices: true });
    const { session } = chromeApis.storage;
    const release = holdSessionGet(session);
    const dispatch = bootWith(chromeApis);
    dispatch(updateSettings({}), {}, vi.fn());
    await flush();
    release();
    await flush();

    expect(await titleIndex(dispatch)).toBe(0);
    expect(session.stored["snippetConf"]).toMatchObject({ showTabIndices: false });
  });

  it.each([
    ["the snippet is edited", { snippets: "settings.showTabIndices = true; // edited" }],
    ["another setting is saved", { basicMappings: {} }],
  ])("keeps the values until a page reports when %s", async (_name, settings) => {
    const chromeApis = browserState({ showTabIndices: true });
    const dispatch = bootWith(chromeApis);
    dispatch({ action: "updateSettings", settings }, {}, vi.fn());
    await flush();

    expect(await titleIndex(dispatch)).toBe(2);
    expect(await titleIndex(bootWith(chromeApis))).toBe(2);
  });

  it.each([
    [
      "Advanced mode is turned off",
      { action: "updateSettings", settings: { showAdvanced: false } },
    ],
    [
      "an empty snippet is saved",
      { action: "updateSettings", settings: { snippets: "", localPath: "" } },
    ],
    [
      "an empty snippet is loaded from a URL",
      { action: "loadSettingsFromUrl", url: "https://example.com/settings.js" },
    ],
    ["all settings are reset", { action: "resetSettings" }],
  ])("returns to the defaults when %s", async (_name, message) => {
    mockRequest.mockResolvedValue(Result.succeed(""));
    const chromeApis = browserState({ showTabIndices: true });
    const { session } = chromeApis.storage;
    const release = holdSessionGet(session);
    const dispatch = bootWith(chromeApis);
    dispatch(message, {}, vi.fn());
    await flush();
    release();
    await flush();
    dispatch({ action: "getSettings" }, {}, vi.fn());
    await flush();

    expect(await titleIndex(dispatch)).toBe(0);
    expect(session.stored["snippetConf"]).toMatchObject({ showTabIndices: false });
  });

  it("returns to the defaults once user scripts are no longer allowed", async () => {
    const chromeApis = { ...browserState({ showTabIndices: true }), userScripts: undefined };
    const dispatch = bootWith(chromeApis);
    for (let i = 0; i < 3; i++) {
      dispatch({ action: "getSettings" }, {}, vi.fn());
      await flush();
    }

    expect(await titleIndex(dispatch)).toBe(0);
    expect(await titleIndex(bootWith(chromeApis))).toBe(0);
    expect(chromeApis.storage.session.set).toHaveBeenCalledOnce();
  });

  it("ignores the report of a page that still runs a removed snippet", async () => {
    const chromeApis = browserState({ showTabIndices: true });
    chromeApis.storage.local.stored["showAdvanced"] = false;
    const dispatch = bootWith(chromeApis);
    dispatch({ action: "getSettings" }, {}, vi.fn());
    await flush();
    dispatch(updateSettings({ showTabIndices: true }), {}, vi.fn());
    await flush();

    expect(await titleIndex(dispatch)).toBe(0);
    expect(await titleIndex(bootWith(chromeApis))).toBe(0);
  });

  it("writes the session storage only once when a removed snippet is noticed", async () => {
    const chromeApis = browserState({ showTabIndices: true });
    chromeApis.storage.local.stored["showAdvanced"] = false;
    const dispatch = bootWith(chromeApis);
    for (let i = 0; i < 3; i++) {
      dispatch({ action: "getSettings" }, {}, vi.fn());
      await flush();
    }

    expect(chromeApis.storage.session.set).toHaveBeenCalledOnce();
  });

  it("falls back to the defaults when the session storage fails", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const chromeApis = browserState();
    const { session } = chromeApis.storage;
    session.get.mockRejectedValue(new Error("unavailable"));
    session.set.mockRejectedValue(new Error("unavailable"));
    const create = vi.fn(async () => ({}));
    const dispatch = bootWith({ ...chromeApis, tabs: { create } });
    const link = { action: "openLink", url: "https://example.com", tab: { tabbed: true } };
    dispatch(link, { tab: tabs[1], frameId: 0 }, vi.fn());
    await flush();
    dispatch(updateSettings({ newTabPosition: "first" }), {}, vi.fn());
    await flush();
    dispatch(link, { tab: tabs[1], frameId: 0 }, vi.fn());
    await flush();

    expect(create.mock.calls).toEqual([
      [expect.objectContaining({ index: 2 })],
      [expect.objectContaining({ index: 0 })],
    ]);
    consoleSpy.mockRestore();
  });
});

describe("start — queued URLs and tab history across a worker restart", () => {
  function bootWorker(session: ReturnType<typeof sessionArea>, inIncognitoContext = false) {
    const listeners: Record<string, (arg: unknown) => void> = {};
    const event = (name: string) => ({
      addListener: (fn: (arg: unknown) => void) => {
        listeners[name] = fn;
      },
    });
    const create = vi.fn();
    const update = vi.fn();
    const dispatch = bootWith({
      extension: { inIncognitoContext },
      storage: { session },
      tabs: {
        onActivated: event("activated"),
        onRemoved: event("removed"),
        query: async () => [],
        create,
        update,
      },
    });
    return {
      create,
      update,
      send: (message: Record<string, unknown>) => dispatch(message, { tab: { id: 1 } }, vi.fn()),
      activate: (tabId: number) => listeners["activated"]?.({ tabId }),
      close: (tabId: number) => listeners["removed"]?.(tabId),
    };
  }

  it("opens the queued URLs as tabs are closed", async () => {
    const session = sessionArea();
    bootWorker(session).send({ action: "queueURLs", urls: ["https://a.com", "https://b.com"] });
    await flush();

    for (const url of ["https://a.com", "https://b.com"]) {
      const restarted = bootWorker(session);
      restarted.close(1);
      await flush();
      expect(restarted.create.mock.calls).toEqual([[{ active: false, url }]]);
    }
  });

  it("opens no URL of a queue that was cleared", async () => {
    const session = sessionArea();
    const first = bootWorker(session);
    first.send({ action: "queueURLs", urls: ["https://a.com"] });
    first.send({ action: "clearQueueURLs" });
    await flush();

    const restarted = bootWorker(session);
    restarted.close(1);
    await flush();
    expect(restarted.create).not.toHaveBeenCalled();
  });

  it("keeps stepping back through the tab history", async () => {
    const session = sessionArea();
    const first = bootWorker(session);
    first.activate(1);
    first.activate(2);
    first.activate(3);
    await flush();

    for (const tabId of [2, 1]) {
      const restarted = bootWorker(session);
      restarted.send({ action: "historyTab", backward: true });
      await flush();
      expect(restarted.update).toHaveBeenCalledWith(tabId, { active: true });
      restarted.activate(tabId);
      await flush();
    }
  });

  it("shares neither the queue nor the history with the incognito worker", async () => {
    const session = sessionArea();
    const regular = bootWorker(session);
    regular.activate(1);
    regular.activate(2);
    regular.send({ action: "queueURLs", urls: ["https://a.com"] });
    await flush();
    const saved = structuredClone(session.stored);

    const incognito = bootWorker(session, true);
    incognito.close(8);
    incognito.send({ action: "goToLastTab" });
    incognito.send({ action: "queueURLs", urls: ["https://secret.example"] });
    incognito.activate(9);
    await flush();

    expect(incognito.create).not.toHaveBeenCalled();
    expect(incognito.update).not.toHaveBeenCalled();
    expect(session.stored).toEqual(saved);
  });

  it("goes to the last used tab", async () => {
    const session = sessionArea();
    const first = bootWorker(session);
    first.activate(1);
    first.activate(2);
    await flush();

    const restarted = bootWorker(session);
    restarted.send({ action: "goToLastTab" });
    await flush();
    expect(restarted.update).toHaveBeenCalledWith(1, { active: true });
  });

  it("loses nothing to events that arrive before the saved state is read", async () => {
    const session = sessionArea();
    const first = bootWorker(session);
    first.activate(1);
    first.activate(2);
    first.send({ action: "queueURLs", urls: ["https://a.com", "https://b.com"] });
    await flush();

    const release = holdSessionGet(session);
    const woken = bootWorker(session);
    woken.close(2);
    woken.activate(3);
    woken.send({ action: "queueURLs", urls: ["https://c.com"] });
    await flush();
    release();
    await flush();
    expect(woken.create.mock.calls).toEqual([[{ active: false, url: "https://a.com" }]]);

    session.get.mockImplementation(() => Promise.resolve(structuredClone(session.stored)));
    const restarted = bootWorker(session);
    restarted.send({ action: "historyTab", backward: true });
    restarted.close(3);
    restarted.close(1);
    await flush();
    expect(restarted.update).toHaveBeenCalledWith(1, { active: true });
    expect(restarted.create.mock.calls.map(([tab]) => tab.url)).toEqual([
      "https://b.com",
      "https://c.com",
    ]);
  });
});

describe("start — tab/window/download handlers delegate to chrome", () => {
  it("openIncognito opens an incognito window for the URL", () => {
    const create = vi.fn();
    const dispatch = bootWith({ windows: { create } });
    dispatch({ action: "openIncognito", url: "https://example.com" }, {}, vi.fn());
    expect(create).toHaveBeenCalledWith({ url: "https://example.com", incognito: true });
  });

  it("download forwards url/filename/saveAs to chrome.downloads", () => {
    const download = vi.fn();
    const dispatch = bootWith({ downloads: { download } });
    dispatch(
      { action: "download", url: "https://x/y.zip", filename: "y.zip", saveAs: true },
      {},
      vi.fn(),
    );
    expect(download).toHaveBeenCalledWith({
      url: "https://x/y.zip",
      filename: "y.zip",
      saveAs: true,
    });
  });

  it("closeDownloadsShelf erases history when clearHistory is set", () => {
    const erase = vi.fn();
    const dispatch = bootWith({ downloads: { erase, setShelfEnabled: vi.fn() } });
    dispatch({ action: "closeDownloadsShelf", clearHistory: true }, {}, vi.fn());
    expect(erase).toHaveBeenCalledWith({ urlRegex: ".*" });
  });

  it("closeDownloadsShelf toggles the shelf off then on without clearHistory", () => {
    const setShelfEnabled = vi.fn();
    const dispatch = bootWith({ downloads: { setShelfEnabled, erase: vi.fn() } });
    dispatch({ action: "closeDownloadsShelf" }, {}, vi.fn());
    expect(setShelfEnabled).toHaveBeenNthCalledWith(1, false);
    expect(setShelfEnabled).toHaveBeenNthCalledWith(2, true);
  });

  it("getDownloads searches and responds with the found items", async () => {
    const items = [{ url: "https://a/1" }];
    const search = vi.fn().mockResolvedValue(items);
    const dispatch = bootWith({ downloads: { search } });
    const sendResponse = vi.fn();
    dispatch(
      { action: "getDownloads", query: { state: "in_progress" }, needResponse: true },
      {},
      sendResponse,
    );
    expect(search).toHaveBeenCalledWith({ state: "in_progress" });
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ downloads: items }));
  });

  it("captureVisibleTab responds with the captured data URL", async () => {
    const captureVisibleTab = vi.fn().mockResolvedValue("data:image/png;base64,AAA");
    const dispatch = bootWith({ tabs: { captureVisibleTab } });
    const sendResponse = vi.fn();
    dispatch({ action: "captureVisibleTab", needResponse: true }, {}, sendResponse);
    expect(captureVisibleTab).toHaveBeenCalledWith({ format: "png" });
    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith({ dataUrl: "data:image/png;base64,AAA" }),
    );
  });

  it("getCaptureSize decodes the capture without document in an MV3 service worker", async () => {
    const captureVisibleTab = vi.fn().mockResolvedValue("data:image/png;base64,AAA");
    vi.stubGlobal("document", undefined);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ blob: () => Promise.resolve(new Blob()) }));
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockResolvedValue({ width: 12, height: 34, close: vi.fn() }),
    );
    // try/finally so a failing assertion still restores the stubbed globals and
    // does not leak them into later tests.
    try {
      const dispatch = bootWith({ tabs: { captureVisibleTab } });
      const sendResponse = vi.fn();
      dispatch({ action: "getCaptureSize", needResponse: true }, {}, sendResponse);
      await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ width: 12, height: 34 }));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("setSurfingkeysIcon picks the disabled icon and targets the sender tab", () => {
    const setIcon = vi.fn();
    const dispatch = bootWith({ browserAction: { setIcon } });
    dispatch({ action: "setSurfingkeysIcon", status: "disabled" }, { tab: { id: 7 } }, vi.fn());
    expect(setIcon).toHaveBeenCalledWith({ path: "icons/48-x.png", tabId: 7 });
  });

  it("request responds with the fetched body on success", async () => {
    mockRequest.mockResolvedValue(Result.succeed("BODY"));
    const dispatch = bootWith({});
    const sendResponse = vi.fn();
    dispatch({ action: "request", url: "https://x", needResponse: true }, {}, sendResponse);
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse).toHaveBeenLastCalledWith({ text: "BODY" });
  });

  it("request responds with an error string on failure", async () => {
    mockRequest.mockResolvedValue(Result.fail(httpError("https://x", "boom", 500)));
    const dispatch = bootWith({});
    const sendResponse = vi.fn();
    dispatch({ action: "request", url: "https://x", needResponse: true }, {}, sendResponse);
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toHaveProperty("error");
  });

  it("setSurfingkeysIcon picks the lurking icon for lurking status", () => {
    const setIcon = vi.fn();
    const dispatch = bootWith({ browserAction: { setIcon } });
    dispatch({ action: "setSurfingkeysIcon", status: "lurking" }, { tab: { id: 3 } }, vi.fn());
    expect(setIcon).toHaveBeenCalledWith({ path: "icons/48-l.png", tabId: 3 });
  });

  it("setSurfingkeysIcon picks the default icon for enabled status", () => {
    const setIcon = vi.fn();
    const dispatch = bootWith({ browserAction: { setIcon } });
    dispatch({ action: "setSurfingkeysIcon", status: "enabled" }, { tab: { id: 3 } }, vi.fn());
    expect(setIcon).toHaveBeenCalledWith({ path: "icons/48.png", tabId: 3 });
  });

  it("setSurfingkeysIcon passes undefined tabId when sender has no tab", () => {
    const setIcon = vi.fn();
    const dispatch = bootWith({ browserAction: { setIcon } });
    dispatch({ action: "setSurfingkeysIcon", status: "disabled" }, {}, vi.fn());
    expect(setIcon).toHaveBeenCalledWith({ path: "icons/48-x.png", tabId: undefined });
  });
});

describe("start — handleMessage dispatch", () => {
  it("logs a message for an unrecognized action", async () => {
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    // The logger keeps "log" records behind the stored logLevels setting, so the level has to be
    // enabled for the message to reach the console at all.
    const dispatch = bootWith({
      storage: {
        local: {
          get: storageGetStub({ logLevels: ["log"] }),
        },
      },
    });
    dispatch({ action: "unknownAction42" }, {}, vi.fn());
    await vi.waitFor(() =>
      expect(consoleSpy).toHaveBeenCalledWith(
        "[unexpected runtime message]",
        expect.objectContaining({ action: "unknownAction42" }),
      ),
    );
    consoleSpy.mockRestore();
  });

  it("sends the result synchronously when needResponse is true and the handler returns a truthy value", () => {
    // getTopURL returns a value synchronously, so with needResponse=true it
    // should call sendResponse immediately rather than pushing to pendingPorts.
    const dispatch = bootDispatch();
    const sendResponse = vi.fn();
    dispatch({ action: "getTopURL", needResponse: true }, {}, sendResponse);
    expect(sendResponse).toHaveBeenCalledWith({ url: "" });
  });

  it("returns undefined when the handler has no needResponse flag", () => {
    const dispatch = bootDispatch();
    const ret = dispatch({ action: "openIncognito", url: "https://x.com" }, {}, vi.fn());
    expect(ret).toBeUndefined();
  });

  it("dispatches to an extra handler without reporting the message as unexpected", async () => {
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const extra = vi.fn();
    const dispatch = bootWith(
      {
        storage: {
          local: {
            get: storageGetStub({ logLevels: ["log"] }),
          },
        },
      },
      { relayedThing: extra },
    );

    const message = { action: "relayedThing", payload: 1 };
    dispatch(message, {}, vi.fn());
    // The unexpected-message record is written behind an asynchronous storage read, so a second
    // dispatch that is genuinely unexpected marks the point by which the first one would have
    // surfaced had it been rejected.
    dispatch({ action: "unknownAction42" }, {}, vi.fn());
    await vi.waitFor(() =>
      expect(consoleSpy).toHaveBeenCalledWith(
        "[unexpected runtime message]",
        expect.objectContaining({ action: "unknownAction42" }),
      ),
    );

    expect(extra).toHaveBeenCalledWith(message, expect.anything(), expect.anything());
    expect(consoleSpy).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "relayedThing" }),
    );
    consoleSpy.mockRestore();
  });

  it("keeps a built-in action when an extra handler claims the same name", () => {
    const extra = vi.fn();
    const dispatch = bootWith({}, { openIncognito: extra });
    dispatch({ action: "openIncognito", url: "https://x.com" }, {}, vi.fn());
    expect(extra).not.toHaveBeenCalled();
  });

  describe("under manifest version 3", () => {
    const mv3Runtime = {
      getManifest: () => ({ version: "0.0.0", manifest_version: 3 }),
      onInstalled: { addListener: () => {} },
    };

    it("answers messages in a browser that lacks runtime.onUserScriptMessage", async () => {
      const dispatch = bootWith({ runtime: mv3Runtime });
      const sendResponse = vi.fn();
      dispatch({ action: "getQueueURLs", needResponse: true }, {}, sendResponse);
      await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ queueURLs: [] }));
    });

    it("keeps a user script's channel open until an asynchronous handler answers", async () => {
      const addListener = vi.fn();
      bootWith({
        runtime: { ...mv3Runtime, onUserScriptMessage: { addListener } },
        tabs: { query: async () => [] },
      });
      const sendResponse = vi.fn();

      const returned = addListener.mock.calls[0]?.[0](
        { action: "getTabs", needResponse: true },
        { tab: { id: 1 } },
        sendResponse,
      );

      expect(returned).toBe(true);
      await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ tabs: [] }));
    });
  });
});

describe("start — removeURL", () => {
  it("handles a single string uid (wraps it into an array) and responds after removal", async () => {
    const remove = vi.fn();
    const dispatch = bootWith({ bookmarks: { remove } });
    const sendResponse = vi.fn();
    dispatch({ action: "removeURL", uid: "Bbookmark-id-1", needResponse: true }, {}, sendResponse);
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ response: "Done" }));
    expect(remove).toHaveBeenCalledWith("bookmark-id-1");
  });

  it("handles an array of uids and only responds after all are done", async () => {
    const deleteUrl = vi.fn();
    const dispatch = bootWith({ history: { deleteUrl } });
    const sendResponse = vi.fn();
    dispatch(
      { action: "removeURL", uid: ["Hhttp://a.com", "Hhttp://b.com"], needResponse: true },
      {},
      sendResponse,
    );
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ response: "Done" }));
    expect(deleteUrl).toHaveBeenCalledWith({ url: "http://a.com" });
    expect(deleteUrl).toHaveBeenCalledWith({ url: "http://b.com" });
    expect(sendResponse).toHaveBeenCalledTimes(1);
  });

  it("focuses the window and removes the tab for type T uid", async () => {
    const windowsUpdate = vi.fn();
    const tabsRemove = vi.fn();
    const dispatch = bootWith({
      windows: { update: windowsUpdate },
      tabs: { remove: tabsRemove },
    });
    const sendResponse = vi.fn();
    dispatch({ action: "removeURL", uid: "T10:42", needResponse: true }, {}, sendResponse);
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ response: "Done" }));
    expect(windowsUpdate).toHaveBeenCalledWith(10, { focused: true });
    expect(tabsRemove).toHaveBeenCalledWith(42);
  });

  it("deletes every listed mark", async () => {
    const mark = { url: "https://example.com/", scrollLeft: 0, scrollTop: 0 };
    let stored: Record<string, unknown> = { marks: { a: mark, b: mark, c: mark, kept: mark } };
    const dispatch = bootWith(
      {
        storage: {
          local: {
            get: storageGetStub({}),
            set: async (items: Record<string, unknown>) => {
              stored = { ...stored, ...items };
            },
          },
        },
      },
      {},
      { loadRawSettings: async () => structuredClone(stored) },
    );
    const sendResponse = vi.fn();
    dispatch(
      { action: "removeURL", uid: ["Ma", "Mb", "Mc"], needResponse: true },
      {},
      sendResponse,
    );
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ response: "Done" }));
    expect(stored["marks"]).toEqual({ kept: mark });
  });
});

describe("start — localData", () => {
  it("sets local storage and broadcasts when data is an Object", () => {
    const localSet = vi.fn();
    const dispatch = bootWith({ storage: { local: { set: localSet } } });
    dispatch({ action: "localData", data: { lastKeys: "abc" } }, {}, vi.fn());
    expect(localSet).toHaveBeenCalledWith({ lastKeys: "abc" });
  });

  it("reads from local storage and responds when data is a string key", async () => {
    const localGet = vi.fn().mockResolvedValue({ lastKeys: "xyz" });
    const dispatch = bootWith({ storage: { local: { get: localGet } } });
    const sendResponse = vi.fn();
    dispatch({ action: "localData", data: "lastKeys", needResponse: true }, {}, sendResponse);
    expect(localGet).toHaveBeenCalledWith("lastKeys");
    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith({ data: { lastKeys: "xyz" } }),
    );
  });
});

describe("start — readComment / editComment when gist initialisation failed", () => {
  it("readComment settles with status 1 when the gist init failed (gist stays empty)", async () => {
    mockRequest.mockResolvedValue(gistsFail());
    const dispatch = bootDispatch();
    const initDone = vi.fn();
    dispatch({ action: "initGist", token: "tok-fail-read", needResponse: true }, {}, initDone);
    await vi.waitFor(() => expect(initDone).toHaveBeenCalled());
    mockRequest.mockReset();

    const sendResponse = vi.fn();
    dispatch(
      { action: "readComment", index: 0, needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );
    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith(
        expect.objectContaining({ status: 1, content: "Please call initGist first!" }),
      ),
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("editComment settles with status 1 when the gist init failed (gist stays empty)", async () => {
    mockRequest.mockResolvedValue(gistsFail());
    const dispatch = bootDispatch();
    const initDone = vi.fn();
    dispatch({ action: "initGist", token: "tok-fail-edit", needResponse: true }, {}, initDone);
    await vi.waitFor(() => expect(initDone).toHaveBeenCalled());
    mockRequest.mockReset();

    const sendResponse = vi.fn();
    dispatch(
      { action: "editComment", index: 0, content: "hello", needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );
    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith(
        expect.objectContaining({ gistResp: expect.objectContaining({ status: 1 }) }),
      ),
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe("start — editComment writes to an existing comment", () => {
  it("writes to the known comment when the index is within the already-listed range", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-edit-existing");

    mockRequest
      .mockResolvedValueOnce(Result.succeed(JSON.stringify([{ id: "c1" }])))
      .mockResolvedValueOnce(Result.succeed("ok"));

    const sendResponse = vi.fn();
    dispatch(
      { action: "editComment", index: 0, content: "updated", needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toHaveProperty("gistResp");
  });
});

describe("start — editComment creates placeholder comments when index exceeds list", () => {
  it("creates a placeholder comment then writes to the final slot", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-edit-create");

    mockRequest
      .mockResolvedValueOnce(Result.succeed(JSON.stringify([]))) // listComment
      .mockResolvedValueOnce(Result.succeed("")) // newComment(".")
      .mockResolvedValueOnce(Result.succeed("")); // newComment(clip)

    const sendResponse = vi.fn();
    dispatch(
      { action: "editComment", index: 1, content: "final", needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(mockRequest).toHaveBeenCalledTimes(3);
  });
});

describe("start — readComment reads from cached comment list", () => {
  it("reads directly from the cached list when the index is within range", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-read-cached");

    // Populate the cachedComments cache by listing first.
    mockRequest.mockResolvedValueOnce(Result.succeed(JSON.stringify([{ id: "c1" }, { id: "c2" }])));
    const listResponse = vi.fn();
    dispatch(
      { action: "readComment", index: 0, needResponse: true },
      { tab: { id: 1 } },
      listResponse,
    );

    mockRequest.mockResolvedValueOnce(Result.succeed(JSON.stringify({ body: "hello" })));
    await vi.waitFor(() => expect(listResponse).toHaveBeenCalled());
    mockRequest.mockReset();

    // Index 1 is within the cached list, so the read happens without listing again.
    mockRequest.mockResolvedValueOnce(Result.succeed(JSON.stringify({ body: "world" })));
    const sendResponse = vi.fn();
    dispatch(
      { action: "readComment", index: 1, needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({ status: 0, content: "world" });
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });
});

describe("start — readComment when register does not exist", () => {
  it("settles with 'Register not exists!' when index is beyond the full list", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-read-not-exists");

    mockRequest.mockResolvedValueOnce(Result.succeed(JSON.stringify([{ id: "c1" }])));
    const sendResponse = vi.fn();
    dispatch(
      { action: "readComment", index: 5, needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({
      status: 1,
      content: "Register not exists!",
    });
  });
});

describe("start — initGist returns cached gist when token matches", () => {
  it("returns the gist id directly when called again with the same token", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-cached");

    // Second initGist with the same token: Gist.initGist resolves the cached gist
    // id without a network round-trip, and the dispatcher forwards the {gist}
    // payload asynchronously (keeping the channel open).
    const sendResponse = vi.fn();
    const ret = dispatch(
      { action: "initGist", token: "tok-cached", needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );
    expect(ret).toBe(true);
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ gist: "gist-id" }));
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe("start — readComment malformed per-comment JSON", () => {
  it("settles with status 1 when the fetched comment body is malformed JSON", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-read-comment-bad-json");

    // The Gist closure is a module singleton, so its cachedComments cache leaks across
    // bootDispatch() calls. Overwrite it with a known single-entry list first so
    // the malformed-body branch is exercised in isolation regardless of prior
    // tests; the per-comment read fails here (no more mock) which only re-primes
    // the cache and is irrelevant to the assertion below.
    mockRequest
      .mockResolvedValueOnce(Result.succeed(JSON.stringify([{ id: "c1" }]))) // listComment
      .mockResolvedValueOnce(Result.succeed(JSON.stringify({ body: "hello" }))); // readComment
    const prime = vi.fn();
    dispatch({ action: "readComment", index: 0, needResponse: true }, { tab: { id: 1 } }, prime);
    await vi.waitFor(() => expect(prime).toHaveBeenCalled());
    mockRequest.mockReset();

    // index 0 now hits the cached entry; its per-comment body is malformed JSON,
    // so parseGist returns null and readComment settles with status 1.
    mockRequest.mockResolvedValueOnce(Result.succeed("not-json"));
    const sendResponse = vi.fn();
    dispatch(
      { action: "readComment", index: 0, needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({ status: 1 });
  });

  it("settles with status 1 when the fetched comment lacks a body", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-read-comment-bad-shape");

    // Prime the singleton's cachedComments cache with a single known entry (see the
    // malformed-JSON sibling test for why the per-comment read here is ignored).
    mockRequest
      .mockResolvedValueOnce(Result.succeed(JSON.stringify([{ id: "c1" }]))) // listComment
      .mockResolvedValueOnce(Result.succeed(JSON.stringify({ body: "hello" }))); // readComment
    const prime = vi.fn();
    dispatch({ action: "readComment", index: 0, needResponse: true }, { tab: { id: 1 } }, prime);
    await vi.waitFor(() => expect(prime).toHaveBeenCalled());
    mockRequest.mockReset();

    // Well-formed JSON whose shape misses the consumed `body` field; valibot
    // rejects it so readComment settles with status 1.
    mockRequest.mockResolvedValueOnce(Result.succeed(JSON.stringify({ id: "c1" })));
    const sendResponse = vi.fn();
    dispatch(
      { action: "readComment", index: 0, needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({ status: 1 });
  });

  it("settles with status 1 when the comment body has malformed percent-encoding", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-read-comment-bad-uri");

    // Prime the singleton's cachedComments cache with a single known entry (see the
    // malformed-JSON sibling test for why the per-comment read here is ignored).
    mockRequest
      .mockResolvedValueOnce(Result.succeed(JSON.stringify([{ id: "c1" }]))) // listComment
      .mockResolvedValueOnce(Result.succeed(JSON.stringify({ body: "hello" }))); // readComment
    const prime = vi.fn();
    dispatch({ action: "readComment", index: 0, needResponse: true }, { tab: { id: 1 } }, prime);
    await vi.waitFor(() => expect(prime).toHaveBeenCalled());
    mockRequest.mockReset();

    // A lone "%" passes the body schema but is malformed percent-encoding, so
    // decodeURIComponent throws; without a guard the callback never settles and
    // the runtime sender hangs forever.
    mockRequest.mockResolvedValueOnce(Result.succeed(JSON.stringify({ body: "%" })));
    const sendResponse = vi.fn();
    dispatch(
      { action: "readComment", index: 0, needResponse: true },
      { tab: { id: 1 } },
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse.mock.calls.at(-1)?.[0]).toMatchObject({ status: 1 });
  });
});

describe("start — initGist clears cachedComments when token changes", () => {
  it("does not reuse comment IDs from a previous gist after switching tokens", async () => {
    const dispatch = bootDispatch();

    await primeGist(dispatch, "tok-switch-A");

    // Populate cachedComments for gist A by reading a comment at index 0.
    // The list returns one comment ("cA1"); the per-comment fetch succeeds.
    mockRequest
      .mockResolvedValueOnce(Result.succeed(JSON.stringify([{ id: "cA1" }]))) // listComment gist-A
      .mockResolvedValueOnce(Result.succeed(JSON.stringify({ body: "hello" }))); // fetchComment cA1
    const firstRead = vi.fn();
    dispatch(
      { action: "readComment", index: 0, needResponse: true },
      { tab: { id: 1 } },
      firstRead,
    );
    await vi.waitFor(() => expect(firstRead).toHaveBeenCalled());
    mockRequest.mockReset();

    mockRequest.mockResolvedValueOnce(
      Result.succeed(
        JSON.stringify([{ description: "cloudboard", files: { cloudboard: {} }, id: "gist-B" }]),
      ),
    );
    const switchDone = vi.fn();
    dispatch(
      { action: "initGist", token: "tok-switch-B", needResponse: true },
      { tab: { id: 1 } },
      switchDone,
    );
    await vi.waitFor(() => expect(switchDone).toHaveBeenCalledWith({ gist: "gist-B" }));
    mockRequest.mockReset();

    // Now readComment index 0 must NOT reuse stale "cA1" from gist A's cache.
    // If cachedComments were not cleared the implementation would skip straight
    // to fetchComment("cA1"), issuing exactly one request.  With the fix it
    // must re-list gist B's comments first (two requests: list then fetch).
    mockRequest
      .mockResolvedValueOnce(Result.succeed(JSON.stringify([{ id: "cB1" }]))) // listComment gist-B
      .mockResolvedValueOnce(Result.succeed(JSON.stringify({ body: "world" }))); // fetchComment cB1
    const afterSwitch = vi.fn();
    dispatch(
      { action: "readComment", index: 0, needResponse: true },
      { tab: { id: 1 } },
      afterSwitch,
    );
    await vi.waitFor(() => expect(afterSwitch).toHaveBeenCalled());

    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(afterSwitch.mock.calls.at(-1)?.[0]).toMatchObject({ status: 0, content: "world" });
  });

  it("does not hit the previous gist when readComment interleaves the token-switch await", async () => {
    const dispatch = bootDispatch();
    await primeGist(dispatch, "tok-race-A");

    // Switch to token-B but hold the new gist lookup pending, so initGist is
    // suspended at `await createOrFindGist` with cachedGist already cleared.
    let resolveGist: (value: unknown) => void = () => {};
    mockRequest.mockReturnValueOnce(
      new Promise<unknown>((res) => {
        resolveGist = res;
      }),
    );
    const switchDone = vi.fn();
    dispatch(
      { action: "initGist", token: "tok-race-B", needResponse: true },
      { tab: { id: 1 } },
      switchDone,
    );
    // Wait until initGist has issued its gist lookup: at that point cachedGist
    // has been reset to "" and the await window is open.
    await vi.waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(1));

    // A readComment racing in during that window must fall back to the
    // "initGist first" guard instead of querying gist A with token B.
    const racingRead = vi.fn();
    dispatch(
      { action: "readComment", index: 0, needResponse: true },
      { tab: { id: 1 } },
      racingRead,
    );
    await vi.waitFor(() => expect(racingRead).toHaveBeenCalled());

    expect(racingRead.mock.calls.at(-1)?.[0]).toMatchObject({
      status: 1,
      content: "Please call initGist first!",
    });
    expect(mockRequest).toHaveBeenCalledTimes(1);

    resolveGist(
      Result.succeed(
        JSON.stringify([{ description: "cloudboard", files: { cloudboard: {} }, id: "gist-B" }]),
      ),
    );
    await vi.waitFor(() => expect(switchDone).toHaveBeenCalledWith({ gist: "gist-B" }));
  });
});
