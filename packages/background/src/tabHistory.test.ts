import { describe, expect, it } from "vitest";

import { createTabHistory } from "./tabHistory";

describe("createTabHistory", () => {
  it("records distinct activations and reports the previous tab", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    h.record(3);
    expect(h.previousTab()).toBe(2);
  });

  it("ignores a re-activation of the tab already at the head", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(1);
    expect(h.previousTab()).toBeUndefined();
  });

  it("has no previous tab until at least two distinct tabs are seen", () => {
    const h = createTabHistory();
    expect(h.previousTab()).toBeUndefined();
    h.record(7);
    expect(h.previousTab()).toBeUndefined();
  });

  it("reports the tab left by a history navigation as the previous one", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    h.record(3);
    expect(h.navigate({ backward: true })).toBe(2);
    h.record(2);
    expect(h.previousTab()).toBe(3);
  });

  it("navigate by absolute index wraps, including negative indices", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    h.record(3);
    expect(h.navigate({ index: 0 })).toBe(1);
    expect(h.navigate({ index: -1 })).toBe(3);
    expect(h.navigate({ index: 1 })).toBe(2);
  });

  it("navigate steps backward and forward, clamped to the ends", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    h.record(3);
    expect(h.navigate({ backward: true })).toBe(2);
    expect(h.navigate({ backward: true })).toBe(1);
    expect(h.navigate({ backward: true })).toBe(1); // clamped at the oldest
    expect(h.navigate({ backward: false })).toBe(2);
  });

  it("returns undefined when navigating an empty ring", () => {
    const h = createTabHistory();
    expect(h.navigate({ backward: true })).toBeUndefined();
    expect(h.navigate({ index: 0 })).toBeUndefined();
  });

  it("skips the single activation its own navigation triggers", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    // Navigating sets the programmatic-switch flag; the onActivated event it
    // causes must not rewrite the ring.
    expect(h.navigate({ index: 0 })).toBe(1);
    h.record(1); // the programmatic activation — must be ignored
    expect(h.navigate({ index: 1 })).toBe(2);
  });

  it("records the next switch after a navigation that stays on the active tab", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    expect(h.navigate({ backward: false })).toBe(2);
    h.record(3);
    expect(h.navigate({ backward: true })).toBe(2);
  });

  it("records the next switch after a navigation to the active tab of another window", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    expect(h.navigate({ backward: true })).toBe(1);
    h.record(3);
    h.record(4);
    expect(h.navigate({ backward: true })).toBe(3);
  });

  it("records a return to the navigated tab after another tab was activated", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    expect(h.navigate({ backward: true })).toBe(1);
    h.record(3);
    h.record(1);
    expect(h.navigate({ backward: true })).toBe(3);
  });

  it("skips every activation of navigations that ran before the first event", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    h.record(3);
    expect(h.navigate({ backward: true })).toBe(2);
    expect(h.navigate({ backward: true })).toBe(1);
    h.record(2);
    h.record(1);
    expect(h.navigate({ backward: false })).toBe(2);
    h.record(2);
    expect(h.navigate({ backward: false })).toBe(3);
  });

  it("skips the activation of a navigation back to a tab that is still being left", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    h.record(3);
    h.record(4);
    expect(h.navigate({ index: 2 })).toBe(3);
    h.record(3);
    expect(h.navigate({ backward: true })).toBe(2);
    expect(h.navigate({ backward: false })).toBe(3);
    h.record(2);
    h.record(3);
    expect(h.navigate({ backward: false })).toBe(4);
  });

  it("skips the activation of a navigation that follows one without an event", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    h.record(3);
    expect(h.navigate({ backward: true })).toBe(2);
    expect(h.navigate({ backward: true })).toBe(1);
    h.record(1);
    h.record(4);
    expect(h.navigate({ backward: true })).toBe(1);
  });

  it("records the next switch after a navigation to a tab that closed before it was activated", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    h.record(3);
    expect(h.navigate({ backward: true })).toBe(2);
    h.remove(2);
    h.record(4);
    h.record(5);
    expect(h.navigate({ backward: true })).toBe(4);
  });

  it("drops a removed tab from the ring", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    h.record(3);
    h.remove(2);
    expect(h.previousTab()).toBe(1);
  });

  it("steps back to the previous tab after a background tab was closed", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    h.record(3);
    h.remove(1);
    expect(h.navigate({ backward: true })).toBe(2);
  });

  it("steps back to the last used tab when closing the active one focused another", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    h.record(3);
    h.remove(3);
    h.record(9);
    expect(h.navigate({ backward: true })).toBe(2);
  });

  it("stays on the last used tab when closing the active one already focused it", () => {
    const h = createTabHistory();
    h.record(1);
    h.record(2);
    h.record(3);
    h.remove(3);
    h.record(2);
    expect(h.navigate({ backward: true })).toBe(2);
  });

  it("keeps only the most recent activations, capped at ten", () => {
    const h = createTabHistory();
    for (let i = 1; i <= 12; i++) {
      h.record(i);
    }
    expect(h.previousTab()).toBe(11);
  });
});
