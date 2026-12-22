import type { ContextualIdentities } from "webextension-polyfill";

import type { BrowserAdapter } from "./browserAdapter";
import { extendObject, getSubSettings } from "./settings";

// The global `browser` from @types/chrome is `typeof chrome`, which would hide
// the Firefox-only contextualIdentities API.
declare const browser: { contextualIdentities: ContextualIdentities.Static };

async function loadRawSettings(
  keys: string | readonly string[] | null | undefined,
  defaultSet?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const rawSet = defaultSet || {};
  const localSet = await chrome.storage.local.get(null);
  extendObject(rawSet, localSet);
  const subset = getSubSettings(rawSet, keys);
  if (chrome.runtime.lastError) {
    subset["error"] =
      "Settings sync may not work thoroughly because of: " + chrome.runtime.lastError.message;
  }
  return subset;
}

function setNewTabUrl(): string {
  return "about:newtab";
}

function getContainerName(_self: unknown) {
  return async (_message: unknown, sender?: { tab?: { cookieStoreId?: string } }) => {
    const cookieStoreId = sender?.tab?.cookieStoreId;
    if (cookieStoreId == null) {
      return { name: null };
    }
    try {
      const container = await browser.contextualIdentities.get(cookieStoreId);
      return { name: container.name };
    } catch {
      return { name: null };
    }
  };
}

function getLatestHistoryItem(
  text: string,
  maxResults: number,
): Promise<chrome.history.HistoryItem[]> {
  return chrome.history.search({
    startTime: 0,
    text,
    maxResults,
  });
}

/** Firefox-specific background glue. */
export const firefoxSpecifics: BrowserAdapter = {
  detectTabTitleChange: true,
  getLatestHistoryItem,
  loadRawSettings,
  setNewTabUrl,
  getContainerName,
};
