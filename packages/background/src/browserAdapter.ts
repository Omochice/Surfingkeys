import type { MessageHandler } from "./messageHandler";

/**
 * The per-browser glue: history search, raw settings load, the new-tab URL, and the Firefox-only
 * container-name handler (a no-op on Chrome).
 */
export type BrowserAdapter = {
  detectTabTitleChange: boolean;
  getLatestHistoryItem: (text: string, maxResults: number) => Promise<chrome.history.HistoryItem[]>;
  loadRawSettings: (
    keys: string | readonly string[] | null | undefined,
    defaultSet?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  setNewTabUrl: () => string;
  getContainerName: (self: Record<string, MessageHandler>) => MessageHandler | undefined;
};
