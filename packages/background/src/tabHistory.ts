import * as v from "valibot";

/** The part of a tab history that can be saved and restored. */
export const tabHistoryStateSchema = v.object({
  ring: v.array(v.number()),
  cursor: v.number(),
  activations: v.array(v.number()),
});
type TabHistoryState = v.InferOutput<typeof tabHistoryStateSchema>;

/**
 * Most-recently-used tab navigation ring: the order tabs were activated in, capped at 11 entries,
 * plus a cursor for stepping back and forth through it. The `record` of a tab that `navigate` has
 * just returned leaves the ring unchanged.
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
  /** The current state, for a later `restore`. */
  snapshot(): TabHistoryState;
  /** Replace the current state. */
  restore(state: TabHistoryState): void;
};

/** Creates an empty tab history. */
export function createTabHistory(): TabHistory {
  let tabHistory: number[] = [];
  let tabHistoryIndex = 0;
  let pendingTargets: number[] = [];
  let activations: number[] = [];

  return {
    record(tabId: number): void {
      activations = [...activations.filter((e) => e !== tabId), tabId];
      const pendingIndex = pendingTargets.indexOf(tabId);
      if (pendingIndex === -1 && tabId != tabHistory.at(-1)) {
        if (tabHistory.length > 10) {
          tabHistory.shift();
        }
        if (tabHistoryIndex != tabHistory.length - 1) {
          tabHistory.splice(tabHistoryIndex + 1, tabHistory.length - 1);
        }
        tabHistory.push(tabId);
        tabHistoryIndex = tabHistory.length - 1;
      }
      pendingTargets = pendingIndex === -1 ? [] : pendingTargets.slice(pendingIndex + 1);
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
      return activations.at(-2);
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
        // Remembering only that a navigation happened would drop the next real switch when the
        // target is already the active tab of its window: activating it fires no event.
        if (target != null && target !== (pendingTargets.at(-1) ?? activations.at(-1))) {
          pendingTargets = [...pendingTargets, target];
        }
        return target;
      }
      return undefined;
    },
    snapshot(): TabHistoryState {
      return { ring: tabHistory, cursor: tabHistoryIndex, activations };
    },
    restore(state: TabHistoryState): void {
      tabHistory = state.ring;
      tabHistoryIndex = state.cursor;
      activations = state.activations;
    },
  };
}
