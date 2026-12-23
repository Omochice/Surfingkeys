import { afterEach, describe, expect, it, vi } from "vitest";

import { initModeHub } from "./mode";
import { getScrollableElements, hasScroll } from "./scrollDetection";

/** Give `el` a layout: `client` visible pixels of 3000, with a browser's scrollTop semantics. */
function layOut(el: HTMLElement, client: number): void {
  let top = 0;
  el.getBoundingClientRect = () => new DOMRect(0, 0, 100, client);
  Object.defineProperties(el, {
    scrollHeight: { value: 3000, configurable: true },
    clientHeight: { value: client, configurable: true },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        // A smooth element only starts an animation, so the offset is unchanged for now.
        if (el.style.getPropertyValue("scroll-behavior") !== "smooth") {
          top = Math.min(3000 - client, Math.max(0, value));
        }
      },
      configurable: true,
    },
  });
}

function makePane(client: number, css: Record<string, string>): HTMLElement {
  const pane = document.createElement("div");
  for (const [property, value] of Object.entries(css)) {
    pane.style.setProperty(property, value);
  }
  layOut(pane, client);
  document.body.append(pane);
  return pane;
}

describe("hasScroll", () => {
  afterEach(() => {
    document.body.replaceChildren();
    document.body.removeAttribute("style");
    document.documentElement.removeAttribute("style");
    for (const property of ["getBoundingClientRect", "scrollHeight", "clientHeight", "scrollTop"]) {
      Reflect.deleteProperty(document.body, property);
    }
  });

  it("detects a pane whose content overflows it", () => {
    expect(hasScroll(makePane(300, { "overflow-y": "auto" }), "y", 16)).toBe(true);
  });

  it("detects a pane with scroll-behavior: smooth", () => {
    const pane = makePane(300, { "overflow-y": "auto", "scroll-behavior": "smooth" });
    expect(hasScroll(pane, "y", 16)).toBe(true);
  });

  it("rejects an element whose overflow is visible", () => {
    expect(hasScroll(makePane(300, { "overflow-y": "visible" }), "y", 16)).toBe(false);
  });

  it("rejects a collapsed pane", () => {
    expect(hasScroll(makePane(0, { "overflow-y": "hidden" }), "y", 16)).toBe(false);
  });

  it("detects <body> only when <html> keeps it from handing its overflow to the viewport", () => {
    layOut(document.body, 300);
    document.body.style.setProperty("overflow-y", "auto");
    expect(hasScroll(document.body, "y", 16)).toBe(false);

    document.documentElement.style.setProperty("overflow-y", "hidden");
    expect(hasScroll(document.body, "y", 16)).toBe(true);
  });

  it.each([
    ["body", "container-type", "inline-size"],
    ["body", "container-type", "inline-size scroll-state"],
    ["body", "contain", "content"],
    ["body", "content-visibility", "auto"],
    ["html", "container-type", "size"],
    ["html", "contain", "layout"],
    ["html", "content-visibility", "auto"],
    ["html", "overflow-x", "clip"],
    ["html", "overflow", "clip"],
  ])("detects <body> when <%s> has %s: %s", (selector, property, value) => {
    layOut(document.body, 300);
    document.body.style.setProperty("overflow-y", "auto");
    document.querySelector<HTMLElement>(selector)?.style.setProperty(property, value);

    expect(hasScroll(document.body, "y", 16)).toBe(true);
  });

  it.each(["body", "html"])(
    "rejects <body> when <%s> is a container for scroll-state queries only",
    (selector) => {
      layOut(document.body, 300);
      document.body.style.setProperty("overflow-y", "auto");
      const el = document.querySelector<HTMLElement>(selector);
      el?.style.setProperty("container-type", "scroll-state");

      expect(el && getComputedStyle(el).containerType).toBe("scroll-state");
      expect(hasScroll(document.body, "y", 16)).toBe(false);
    },
  );

  it("lets the page see the scroll event of a scroll that follows it", () => {
    initModeHub({
      notify: () => {},
      isInUIFrame: () => false,
      reportIssue: () => {},
      tabOpenLink: () => {},
      getExtensionURL: (path) => path,
      log: () => {},
      surfingkeys: undefined,
    });
    const pane = makePane(300, { "overflow-y": "auto" });
    const onScroll = vi.fn();
    pane.addEventListener("scroll", onScroll);

    hasScroll(pane, "y", 16);
    pane.scrollTop += 70;
    // A browser fires one scroll event for all offset changes made in the same frame.
    pane.dispatchEvent(new Event("scroll"));

    expect(onScroll).toHaveBeenCalledOnce();
  });

  it("returns false for an element with scrollTop=0 and no effective scroll", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    // jsdom elements have no layout, so both scrollTop and the bounding rect are 0.
    expect(hasScroll(el, "y", 16)).toBe(false);
    document.body.innerHTML = "";
  });

  it("returns true when scrollTop already meets the barSize threshold", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "scrollTop", { get: () => 100, configurable: true });
    document.body.appendChild(el);
    expect(hasScroll(el, "y", 16)).toBe(true);
    document.body.innerHTML = "";
  });

  it("checks horizontal scroll (x direction) — returns false when scrollLeft is 0", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    // jsdom elements have no layout, so both scrollLeft and the bounding rect are 0.
    expect(hasScroll(el, "x", 16)).toBe(false);
    document.body.innerHTML = "";
  });

  it("checks horizontal scroll (x direction) — returns true when scrollLeft meets threshold", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "scrollLeft", { get: () => 50, configurable: true });
    document.body.appendChild(el);
    expect(hasScroll(el, "x", 16)).toBe(true);
    document.body.innerHTML = "";
  });
});

describe("getScrollableElements", () => {
  it("returns no elements on a page without scrollable content", () => {
    document.body.innerHTML = "<div><p>plain text</p></div>";
    expect(getScrollableElements()).toEqual([]);
    document.body.innerHTML = "";
  });

  it("returns no elements when the document has no body", () => {
    // Content scripts can run before <body> exists (document_start) and on
    // body-less documents such as XML/SVG.
    const body = document.body;
    body.remove();
    try {
      expect(getScrollableElements()).toEqual([]);
    } finally {
      document.documentElement.appendChild(body);
    }
  });
});
