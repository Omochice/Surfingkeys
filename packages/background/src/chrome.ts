import { filterByTitleOrUrl } from "@sk/common/utils";

import type { BrowserAdapter } from "./browserAdapter";
import { LOG } from "./log";
import { extendObject, getSubSettings, save } from "./settings";

async function loadRawSettings(
  keys: string | readonly string[] | null | undefined,
  defaultSet?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const rawSet = defaultSet || {};
  const localSet = await chrome.storage.local.get(null);
  const localSavedAt = localSet["savedAt"] || 0;
  const syncSet = await chrome.storage.sync.get(null);
  const syncSavedAt = syncSet["savedAt"] || 0;
  if (localSavedAt > syncSavedAt) {
    extendObject(rawSet, localSet);
    const subset = getSubSettings(rawSet, keys);
    // Promise-based storage rejects on failure (it does not set
    // chrome.runtime.lastError), so a failed sync mirror is surfaced as `error`
    // on the returned settings instead of rejecting the whole load.
    try {
      await save(chrome.storage.sync, localSet);
    } catch (error) {
      subset["error"] =
        "Settings sync may not work thoroughly because of: " +
        (Error.isError(error) ? error.message : String(error));
    }
    return subset;
  }
  if (localSavedAt < syncSavedAt) {
    delete syncSet["localPath"];
    extendObject(rawSet, localSet);
    extendObject(rawSet, syncSet);
    // The local write is fire-and-forget (sync is the source of truth in this
    // branch), but a rejection (e.g. local quota) must be caught: an unhandled
    // rejection can terminate the MV3 service worker.
    save(chrome.storage.local, syncSet).catch((error) => {
      LOG("error", "Failed to mirror sync settings to local storage:", error);
    });
    return getSubSettings(rawSet, keys);
  }
  extendObject(rawSet, localSet);
  return getSubSettings(rawSet, keys);
}

function setNewTabUrl(): string {
  return "chrome://newtab/";
}

function getContainerName(_self: unknown): undefined {}

async function getLatestHistoryItem(
  text: string,
  maxResults: number,
): Promise<chrome.history.HistoryItem[]> {
  // chrome.history.search has no substring filter, so filter locally and widen the query until enough
  // matches are found or history is exhausted.
  // Paging by endTime could revisit the same pages forever: lastVisitTime is the URL's latest visit overall,
  // which can be later than the page it was found in.
  for (let limit = maxResults * Math.pow(10, Math.min(2, text.length)); ; limit *= 10) {
    const items = await chrome.history.search({ startTime: 0, text: "", maxResults: limit });
    const matches = filterByTitleOrUrl(items, text, false);
    if (items.length < limit || matches.length >= maxResults) {
      return matches.slice(0, maxResults);
    }
  }
}

/** Chrome-specific background glue. */
export const chromeSpecifics: BrowserAdapter = {
  detectTabTitleChange: true,
  getLatestHistoryItem,
  loadRawSettings,
  setNewTabUrl,
  getContainerName,
};
