import { SAFE_HTML_OPTIONS, setSanitizedContent } from "@sk/core/utils";
import { describe, expect, it } from "vitest";

// jsdom has no Element.setHTML, and the DOMPurify shim of the unit suite would mask the real
// sanitizer dropping the class and data-* attributes that styling and the key picker need.
describe("Element.setHTML attribute preservation in a real browser", () => {
  it("keeps the class and data-* attributes that styling and behaviour rely on", () => {
    const el = document.createElement("div");
    el.setHTML(
      '<span class="annotation" data-origin="j" data-custom="gg">x</span>',
      SAFE_HTML_OPTIONS,
    );
    const span = el.querySelector("span");
    expect(span?.className).toBe("annotation");
    expect(span?.dataset.origin).toBe("j");
    expect(span?.dataset.custom).toBe("gg");
  });

  it("still strips scripts, event handlers, and javascript: URLs", () => {
    const el = document.createElement("div");
    el.setHTML(
      '<span class="a" onclick="evil()">x</span><a href="javascript:evil()">y</a><script>evil()</script>',
      SAFE_HTML_OPTIONS,
    );
    expect(el.querySelector("script")).toBeNull();
    expect(el.querySelector("span")?.getAttribute("onclick")).toBeNull();
    expect(el.querySelector("span")?.className).toBe("a");
    expect(el.querySelector("a")?.getAttribute("href")).toBeNull();
  });

  it("keeps style attributes intentionally, matching DOMPurify and the UI that depends on them", () => {
    // Internal markup relies on style (favicon backgrounds, the omnibar search icon's width), which
    // the default sanitizer would drop.
    // The browser normalises the value, so an exact match would fail.
    const el = document.createElement("div");
    el.setHTML('<span style="width: 20px;">x</span>', SAFE_HTML_OPTIONS);
    expect(el.querySelector("span")?.getAttribute("style")).toContain("20px");
  });

  it("preserves attributes through setSanitizedContent (the shared helper)", () => {
    const el = document.createElement("div");
    setSanitizedContent(el, '<div class="remove"><input type="checkbox" /></div>');
    expect(el.querySelector("div")?.className).toBe("remove");
    expect(el.querySelector("input")?.getAttribute("type")).toBe("checkbox");
  });
});
