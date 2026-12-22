import { describe, expect, it } from "vitest";

import { hintLabel, hintLink, refreshHints } from "./hintLabels";

// The expected values below are whatever the current code produces, not a
// hand-authored spec.
function makeHint(label: string, link: unknown) {
  const el = document.createElement("div");
  hintLabel.set(el, label);
  hintLink.set(el, link);
  return el;
}

describe("refreshHints (characterization)", () => {
  it("returns the matched element's link with zero candidates on exact match", () => {
    const a = makeHint("ab", "LINK_A");
    const b = makeHint("cd", "LINK_B");
    expect(refreshHints([a, b], "ab")).toEqual({ candidates: 0, matched: "LINK_A" });
  });

  it("counts a prefix match, shows it, and highlights the typed prefix in innerHTML", () => {
    const a = makeHint("abc", "LINK_A");
    const result = refreshHints([a], "ab");
    expect(result).toEqual({ candidates: 1 });
    expect(a.style.opacity).toBe("1");
    expect(a.innerHTML).toBe('<span style="opacity: 0.2;">ab</span>c');
  });

  it("hides a non-matching hint via opacity 0", () => {
    const a = makeHint("xyz", "LINK_A");
    refreshHints([a], "ab");
    expect(a.style.opacity).toBe("0");
  });

  it("returns the single hint's link when no keys are pressed", () => {
    const a = makeHint("ab", "LINK_A");
    expect(refreshHints([a], "")).toEqual({ candidates: 0, matched: "LINK_A" });
  });

  it("shows every hint and restores its label when no keys are pressed", () => {
    const a = makeHint("ab", "LINK_A");
    const b = makeHint("cd", "LINK_B");
    const result = refreshHints([a, b], "");
    expect(result).toEqual({ candidates: 2 });
    expect(a.style.opacity).toBe("1");
    expect(a.innerHTML).toBe("ab");
  });
});

describe("refreshHints — additional branches", () => {
  it("accumulates multiple prefix-matched candidates in a single pass", () => {
    const a = makeHint("aa", "LINK_A");
    const b = makeHint("ab", "LINK_B");
    const c = makeHint("bc", "LINK_C");
    const result = refreshHints([a, b, c], "a");
    expect(result.candidates).toBe(2);
    expect(a.style.opacity).toBe("1");
    expect(b.style.opacity).toBe("1");
    expect(c.style.opacity).toBe("0");
  });

  it("stops iterating immediately when an exact match is found", () => {
    const a = makeHint("ab", "LINK_A");
    const b = makeHint("ab", "LINK_B");
    const result = refreshHints([a, b], "ab");
    expect(result.matched).toBe("LINK_A");
    expect(result.candidates).toBe(0);
  });
});
