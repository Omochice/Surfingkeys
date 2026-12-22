/**
 * Most-recently-used tab navigation ring: the order tabs were activated in (capped at the last 10)
 * plus a cursor for stepping back and forth through it. Navigating sets a flag so the activation it
 * triggers is ignored rather than rewriting the ring.
 */
export type TabHistory = {
  /** Record an external tab activation. */
  record(tabId: number): void;
  /** Drop a closed tab. */
  remove(tabId: number): void;
  /** The tab activated just before the current one, or undefined if none. */
  previousTab(): number | undefined;
  /**
   * Move the cursor and return the tab to activate: `index` jumps to an absolute (wrapping)
   * position, otherwise step backward/forward clamped to the ends. Returns undefined when the ring
   * is empty.
   */
  navigate(message: { index?: unknown; backward?: boolean | undefined }): number | undefined;
};

export function createTabHistory(): TabHistory {
  let tabHistory: number[] = [];
  let tabHistoryIndex = 0;
  let historyTabAction = false;
  let activations: number[] = [];

  return {
    record(tabId: number): void {
      activations = [...activations.filter((e) => e !== tabId), tabId];
      if (!historyTabAction && tabId != tabHistory.at(-1)) {
        if (tabHistory.length > 10) {
          tabHistory.shift();
        }
        if (tabHistoryIndex != tabHistory.length - 1) {
          tabHistory.splice(tabHistoryIndex + 1, tabHistory.length - 1);
        }
        tabHistory.push(tabId);
        tabHistoryIndex = tabHistory.length - 1;
      }
      historyTabAction = false;
    },
    remove(tabId: number): void {
      activations = activations.filter((e) => e !== tabId);
      // Shifting for an entry at the cursor as well would skip a tab: after the active tab closes,
      // stepping backward has to land on the entry before it.
      tabHistoryIndex -= tabHistory.slice(0, tabHistoryIndex).filter((e) => e === tabId).length;
      tabHistory = tabHistory.filter((e) => {
        return e !== tabId;
      });
    },
    previousTab(): number | undefined {
      if (tabHistory.length > 1) {
        return tabHistory.at(-2);
      }
      return undefined;
    },
    navigate(message: { index?: unknown; backward?: boolean | undefined }): number | undefined {
      if (tabHistory.length > 0) {
        if (Object.hasOwn(message, "index")) {
          tabHistoryIndex =
            (Number.parseInt(String(message.index)) + tabHistory.length) % tabHistory.length;
        } else {
          tabHistoryIndex += message.backward ? -1 : 1;
          if (tabHistoryIndex < 0) {
            tabHistoryIndex = 0;
          } else if (tabHistoryIndex >= tabHistory.length) {
            tabHistoryIndex = tabHistory.length - 1;
          }
        }
        const target = tabHistory[tabHistoryIndex];
        // Setting the flag unconditionally would drop the next real switch: activating the active
        // tab fires no event that clears it.
        historyTabAction = target !== activations.at(-1);
        return target;
      }
      return undefined;
    },
  };
}
