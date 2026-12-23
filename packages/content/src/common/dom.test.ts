import { describe, expect, it } from "vitest";

import { requireElement } from "./dom";

describe("requireElement", () => {
  it("returns the element matching the selector", () => {
    const el = document.createElement("div");
    el.id = "require-element-target";
    document.body.appendChild(el);
    try {
      expect(requireElement("#require-element-target")).toBe(el);
    } finally {
      el.remove();
    }
  });

  it("throws with the selector when no element matches", () => {
    expect(() => requireElement("#require-element-missing")).toThrow(
      "required element not found: #require-element-missing",
    );
  });
});
