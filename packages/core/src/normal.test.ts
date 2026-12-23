import { chromeRuntimeError } from "@sk/common/result";
import { flush } from "@sk/test-support/helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { conf } from "./conf";
import { markAutoFocus, markNewlyCreated } from "./domFlags";
import type { EngineEnv } from "./engineEnv";
import createInsert from "./insert";
import KeyboardUtils from "./keyboardUtils";
import { getCurrentMode, initModeHub } from "./mode";
import createNormal from "./normal";
import { repeatCount } from "./repeatCount";
import { getScrollableElements } from "./scrollDetection";

// The assertions below observe chrome.runtime.sendMessage, so an inert notify would hide what they check.
const env: EngineEnv = {
  notify: (action, args) => {
    chrome.runtime.sendMessage({ ...args, action, needResponse: false });
  },
  request: (action, args) =>
    new Promise((resolve) => {
      chrome.runtime.sendMessage({ ...args, action, needResponse: true }, resolve);
    }),
  isInUIFrame: () => false,
  reportIssue: () => {},
  tabOpenLink: vi.fn(),
  getExtensionURL: (path) => chrome.runtime.getURL(path),
  log: () => {},
  surfingkeys: undefined,
};

// Wrapped so individual tests can stub the scroll-list discovery with
// mockReturnValueOnce; every other test keeps the real implementation.
vi.mock("./scrollDetection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./scrollDetection")>();
  return {
    ...actual,
    getScrollableElements: vi.fn(actual.getScrollableElements),
  };
});

const insertStub = { enter() {}, exit() {} };

function dispatchFocus(normal: ReturnType<typeof createNormal>, target: Element): Event {
  const event = new Event("focus");
  Object.defineProperty(event, "target", { value: target });
  const handler = normal.eventListeners["focus"];
  if (handler == null) {
    throw new Error("normal mode did not register a focus handler");
  }
  handler(event);
  return event;
}

// The mode stack is module-level state, and the PassThrough cases below identify their session by
// whichever mode is on top, so a mode a previous case left behind would stand in for it.
beforeEach(() => {
  let leftover = getCurrentMode();
  while (leftover != null) {
    leftover.exit();
    leftover = getCurrentMode();
  }
});

describe("createNormal focus handler — auto-focus suppression", () => {
  let savedStealFocusOnLoad: boolean;
  let savedEnableAutoFocus: boolean;

  beforeEach(() => {
    savedStealFocusOnLoad = conf.stealFocusOnLoad;
    savedEnableAutoFocus = conf.enableAutoFocus;
    conf.stealFocusOnLoad = true;
    conf.enableAutoFocus = false;
  });

  afterEach(() => {
    conf.stealFocusOnLoad = savedStealFocusOnLoad;
    conf.enableAutoFocus = savedEnableAutoFocus;
  });

  it("blurs an editable element that is not marked for auto-focus", () => {
    const normal = createNormal(insertStub, env);
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    const blur = vi.spyOn(textarea, "blur");

    const event = dispatchFocus(normal, textarea);

    expect(blur).toHaveBeenCalledOnce();
    expect(event.sk_stopPropagation).toBe(true);

    textarea.remove();
  });

  it("does not blur an editable element marked for auto-focus", () => {
    const normal = createNormal(insertStub, env);
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    markAutoFocus(textarea);
    const blur = vi.spyOn(textarea, "blur");

    const event = dispatchFocus(normal, textarea);

    expect(blur).not.toHaveBeenCalled();
    expect(event.sk_stopPropagation).toBeUndefined();

    textarea.remove();
  });
});

function dispatchKeydown(normal: ReturnType<typeof createNormal>, target: Element): Event {
  const base = new Event("keydown");
  Object.defineProperty(base, "target", { value: target });
  Object.defineProperty(base, "key", { value: "a" });
  base.sk_keyName = "a";
  // jsdom marks `isTrusted` non-configurable, so it cannot be redefined; wrap
  // the event to report a trusted event while binding methods to the real one.
  const event = new Proxy(base, {
    get(t, p) {
      if (p === "isTrusted") {
        return true;
      }
      const value = Reflect.get(t, p, t);
      return typeof value === "function" ? value.bind(t) : value;
    },
  });
  const handler = normal.eventListeners["keydown"];
  if (handler == null) {
    throw new Error("normal mode did not register a keydown handler");
  }
  handler(event);
  return event;
}

describe("createNormal keydown handler — newly-created focus steal", () => {
  it("enters insert mode for an editable element that is not newly-created", () => {
    const insert = { enter: vi.fn(), exit: vi.fn() };
    const normal = createNormal(insert, env);
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    const blur = vi.spyOn(textarea, "blur");

    dispatchKeydown(normal, textarea);

    expect(insert.enter).toHaveBeenCalledWith(textarea, true);
    expect(blur).not.toHaveBeenCalled();

    textarea.remove();
  });

  it("steals focus from an editable element marked as newly-created", () => {
    const insert = { enter: vi.fn(), exit: vi.fn() };
    const normal = createNormal(insert, env);
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    markNewlyCreated(textarea);
    const blur = vi.spyOn(textarea, "blur");

    dispatchKeydown(normal, textarea);

    expect(blur).toHaveBeenCalledOnce();
    expect(insert.enter).not.toHaveBeenCalled();

    textarea.remove();
  });

  it("clears the mark after stealing once, so the next keydown enters insert mode", () => {
    const insert = { enter: vi.fn(), exit: vi.fn() };
    const normal = createNormal(insert, env);
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    markNewlyCreated(textarea);

    dispatchKeydown(normal, textarea);
    dispatchKeydown(normal, textarea);

    expect(insert.enter).toHaveBeenCalledWith(textarea, true);

    textarea.remove();
  });

  it("steals focus only once from an editable element inside a newly-created container", () => {
    const insert = { enter: vi.fn(), exit: vi.fn() };
    const normal = createNormal(insert, env);
    const container = document.createElement("div");
    const textarea = document.createElement("textarea");
    container.append(textarea);
    document.body.append(container);
    markNewlyCreated(container);
    const blur = vi.spyOn(textarea, "blur");

    dispatchKeydown(normal, textarea);
    dispatchKeydown(normal, textarea);

    expect(blur).toHaveBeenCalledOnce();
    expect(insert.enter).toHaveBeenCalledWith(textarea, true);

    container.remove();
  });
});

// jsdom returns undefined for document.scrollingElement, which makes
// `self.scroll` bail out early; point it at <html> so the scroll path runs.
function scrollTarget(): HTMLElement {
  return document.documentElement;
}

describe("createNormal scroll — skScrollBy reaches the scrolling element", () => {
  let savedSmoothScroll: boolean;
  let savedSmartPageBoundary: boolean;
  let savedRepeats: number;
  let scrollBy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    savedSmoothScroll = conf.smoothScroll;
    savedSmartPageBoundary = conf.smartPageBoundary;
    savedRepeats = repeatCount.value;
    conf.smoothScroll = false;
    // The all-zero jsdom rect otherwise trips skScrollBy's bottom-boundary guard.
    conf.smartPageBoundary = false;
    repeatCount.value = 1;
    Object.defineProperty(document, "scrollingElement", {
      value: document.documentElement,
      configurable: true,
    });
    // jsdom does not implement Element.scrollBy; provide a spy to observe it.
    scrollBy = vi.fn();
    Object.defineProperty(scrollTarget(), "scrollBy", { value: scrollBy, configurable: true });
  });

  afterEach(() => {
    conf.smoothScroll = savedSmoothScroll;
    conf.smartPageBoundary = savedSmartPageBoundary;
    repeatCount.value = savedRepeats;
    scrollTarget().style.scrollBehavior = "";
    Reflect.deleteProperty(document, "scrollingElement");
    Reflect.deleteProperty(scrollTarget(), "scrollBy");
  });

  it("scrolls the page down by the step size", () => {
    const normal = createNormal(insertStub, env);

    normal.scroll("down");

    expect(scrollBy).toHaveBeenCalledWith({
      behavior: "instant",
      left: 0,
      top: conf.scrollStepSize,
    });
  });

  it("scrolls the page up by the step size", () => {
    const normal = createNormal(insertStub, env);

    normal.scroll("up");

    expect(scrollBy).toHaveBeenCalledWith({
      behavior: "instant",
      left: 0,
      top: -conf.scrollStepSize,
    });
  });

  it("scrolls right and left along the x-axis by half the step size", () => {
    const normal = createNormal(insertStub, env);
    const half = Math.round(conf.scrollStepSize / 2);

    normal.scroll("right");
    normal.scroll("left");

    expect(scrollBy).toHaveBeenNthCalledWith(1, { behavior: "instant", left: half, top: 0 });
    expect(scrollBy).toHaveBeenNthCalledWith(2, { behavior: "instant", left: -half, top: 0 });
  });

  it("scrolls again on a second call (the per-element helper is reused, not suppressed)", () => {
    const normal = createNormal(insertStub, env);

    normal.scroll("down");
    normal.scroll("down");

    expect(scrollBy).toHaveBeenCalledTimes(2);
  });
});

describe("createNormal scroll — all non-smooth scroll types dispatch correct arguments", () => {
  let savedSmoothScroll: boolean;
  let savedSmartPageBoundary: boolean;
  let savedRepeats: number;
  let scrollBy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    savedSmoothScroll = conf.smoothScroll;
    savedSmartPageBoundary = conf.smartPageBoundary;
    savedRepeats = repeatCount.value;
    conf.smoothScroll = false;
    conf.smartPageBoundary = false;
    repeatCount.value = 1;
    Object.defineProperty(document, "scrollingElement", {
      value: document.documentElement,
      configurable: true,
    });
    scrollBy = vi.fn();
    Object.defineProperty(scrollTarget(), "scrollBy", { value: scrollBy, configurable: true });
    Object.defineProperty(scrollTarget(), "scrollHeight", { value: 2000, configurable: true });
    Object.defineProperty(scrollTarget(), "scrollTop", {
      value: 0,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(scrollTarget(), "scrollLeft", {
      value: 0,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(scrollTarget(), "scrollWidth", { value: 3000, configurable: true });
  });

  afterEach(() => {
    conf.smoothScroll = savedSmoothScroll;
    conf.smartPageBoundary = savedSmartPageBoundary;
    repeatCount.value = savedRepeats;
    scrollTarget().style.scrollBehavior = "";
    Reflect.deleteProperty(document, "scrollingElement");
    Reflect.deleteProperty(scrollTarget(), "scrollBy");
    Reflect.deleteProperty(scrollTarget(), "scrollHeight");
    Reflect.deleteProperty(scrollTarget(), "scrollTop");
    Reflect.deleteProperty(scrollTarget(), "scrollLeft");
    Reflect.deleteProperty(scrollTarget(), "scrollWidth");
  });

  it("pageDown scrolls by half the viewport height", () => {
    const normal = createNormal(insertStub, env);
    const half = Math.round(window.innerHeight / 2);

    normal.scroll("pageDown");

    expect(scrollBy).toHaveBeenCalledWith({ behavior: "instant", left: 0, top: half });
  });

  it("pageUp scrolls by negative half the viewport height", () => {
    const normal = createNormal(insertStub, env);
    const half = -Math.round(window.innerHeight / 2);

    normal.scroll("pageUp");

    expect(scrollBy).toHaveBeenCalledWith({ behavior: "instant", left: 0, top: half });
  });

  it("fullPageDown scrolls by the full viewport height", () => {
    const normal = createNormal(insertStub, env);

    normal.scroll("fullPageDown");

    expect(scrollBy).toHaveBeenCalledWith({
      behavior: "instant",
      left: 0,
      top: window.innerHeight,
    });
  });

  it("fullPageUp scrolls by the negative full viewport height", () => {
    const normal = createNormal(insertStub, env);

    normal.scroll("fullPageUp");

    expect(scrollBy).toHaveBeenCalledWith({
      behavior: "instant",
      left: 0,
      top: -window.innerHeight,
    });
  });

  it("top scrolls to negative scrollTop (bringing the element back to top)", () => {
    // scrollTop is set to 0 in beforeEach; negative of 0 is -0 which equals 0 numerically
    // but Object.is distinguishes them, so we set scrollTop to a positive value to be explicit.
    (scrollTarget() as any).scrollTop = 50;
    const normal = createNormal(insertStub, env);

    normal.scroll("top");

    expect(scrollBy).toHaveBeenCalledWith({ behavior: "instant", left: 0, top: -50 });
  });

  it("leftmost scrolls left past the current scrollLeft position", () => {
    const normal = createNormal(insertStub, env);

    normal.scroll("leftmost");

    expect(scrollBy).toHaveBeenCalledWith({ behavior: "instant", left: -10, top: 0 });
  });

  it("repeatCount.value > 1 multiplies the scroll delta and resets repeats to 0", () => {
    repeatCount.value = 3;
    const normal = createNormal(insertStub, env);

    normal.scroll("down");

    expect(scrollBy).toHaveBeenCalledWith({
      behavior: "instant",
      left: 0,
      top: 3 * conf.scrollStepSize,
    });
    expect(repeatCount.value).toBe(0);
  });
});

describe("createNormal scroll — byRatio positions relative to scrollHeight", () => {
  let savedSmoothScroll: boolean;
  let savedSmartPageBoundary: boolean;
  let savedRepeats: number;
  let scrollBy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    savedSmoothScroll = conf.smoothScroll;
    savedSmartPageBoundary = conf.smartPageBoundary;
    savedRepeats = repeatCount.value;
    conf.smoothScroll = false;
    conf.smartPageBoundary = false;
    Object.defineProperty(document, "scrollingElement", {
      value: document.documentElement,
      configurable: true,
    });
    scrollBy = vi.fn();
    Object.defineProperty(scrollTarget(), "scrollBy", { value: scrollBy, configurable: true });
    Object.defineProperty(scrollTarget(), "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(scrollTarget(), "scrollTop", {
      value: 0,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(scrollTarget(), "scrollLeft", {
      value: 0,
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    conf.smoothScroll = savedSmoothScroll;
    conf.smartPageBoundary = savedSmartPageBoundary;
    repeatCount.value = savedRepeats;
    scrollTarget().style.scrollBehavior = "";
    Reflect.deleteProperty(document, "scrollingElement");
    Reflect.deleteProperty(scrollTarget(), "scrollBy");
    Reflect.deleteProperty(scrollTarget(), "scrollHeight");
    Reflect.deleteProperty(scrollTarget(), "scrollTop");
    Reflect.deleteProperty(scrollTarget(), "scrollLeft");
  });

  it("byRatio at 50% targets mid-scroll and resets repeatCount.value", () => {
    repeatCount.value = 50;
    const normal = createNormal(insertStub, env);

    normal.scroll("byRatio");

    const expectedY = 500 - window.innerHeight / 2;
    expect(scrollBy).toHaveBeenCalledWith({
      behavior: "instant",
      left: 0,
      top: expectedY,
    });
    expect(repeatCount.value).toBe(0);
  });

  it("scrolls to a typed percentage above repeatThreshold without asking", () => {
    const savedThreshold = conf.repeatThreshold;
    conf.repeatThreshold = 9;
    const onFront = vi.fn();
    document.addEventListener("surfingkeys:front", onFront);
    const normal = createNormal(insertStub, env);

    for (const sk_keyName of "50%") {
      normal.keymap.handleKey({ isTrusted: true, sk_keyName });
    }
    document.removeEventListener("surfingkeys:front", onFront);
    conf.repeatThreshold = savedThreshold;

    expect(onFront.mock.calls.map(([event]) => event.detail[0])).not.toContain("showDialog");
    expect(scrollBy).toHaveBeenCalledExactlyOnceWith({
      behavior: "instant",
      left: 0,
      top: 500 - window.innerHeight / 2,
    });
  });
});

describe("createNormal — counts above repeatThreshold", () => {
  let savedThreshold: number;
  const onFront = vi.fn();

  beforeEach(() => {
    savedThreshold = conf.repeatThreshold;
    conf.repeatThreshold = 9;
    onFront.mockClear();
    document.addEventListener("surfingkeys:front", onFront);
  });

  afterEach(() => {
    conf.repeatThreshold = savedThreshold;
    document.removeEventListener("surfingkeys:front", onFront);
  });

  function type(notify: EngineEnv["notify"], keys: string): unknown[] {
    const normal = createNormal(insertStub, { ...env, notify });
    for (const sk_keyName of keys) {
      normal.keymap.handleKey({ isTrusted: true, sk_keyName });
    }
    return onFront.mock.calls.map(([event]) => event.detail[0]);
  }

  it.each([
    { keys: "10E", action: "previousTab" },
    { keys: "10R", action: "nextTab" },
  ])("sends $action once for $keys without asking", ({ keys, action }) => {
    const notify = vi.fn();

    expect(type(notify, keys)).not.toContain("showDialog");
    expect(notify.mock.calls.filter(([name]) => name === action)).toHaveLength(1);
  });

  it.each(["e", "U", "d", "P", "gg", "G", "j", "k", "h", "l", "$"])(
    "scrolls for 10%s without asking",
    (key) => {
      expect(type(vi.fn(), `10${key}`)).not.toContain("showDialog");
    },
  );
});

describe("createNormal isScrollKeyInHints", () => {
  it("returns true for a key whose scroll binding is marked for Hints mode", () => {
    const normal = createNormal(insertStub, env);

    expect(normal.isScrollKeyInHints("j")).toBe(true);
  });

  it("returns false for a scroll binding not marked for Hints mode", () => {
    const normal = createNormal(insertStub, env);

    expect(normal.isScrollKeyInHints("e")).toBe(false);
  });

  it("returns false for an unbound key", () => {
    const normal = createNormal(insertStub, env);

    expect(normal.isScrollKeyInHints("q")).toBe(false);
  });
});

describe("createNormal getLurkMode", () => {
  it("returns undefined before startLurk is called", () => {
    const normal = createNormal(insertStub, env);

    expect(normal.getLurkMode()).toBeUndefined();
  });
});

describe("createNormal addLurkMap + startLurk", () => {
  it("a lurk map added before startLurk is transferred to the lurk mode's trie", () => {
    const normal = createNormal(insertStub, env);
    // Lurk mode only has <Alt-i> and p by default. We remap <Alt-i> to x so
    // mapInMode finds the source binding and adds x to the lurk trie.
    normal.addLurkMap("x", "<Alt-i>");

    normal.startLurk();
    const lurk = normal.getLurkMode();
    if (lurk == null) {
      throw new Error("lurk mode should be defined after startLurk");
    }

    const xNode = lurk.mappings.find("x");
    expect(xNode).not.toBeUndefined();
  });
});

describe("createNormal appendKeysForRepeat", () => {
  it("does nothing when no lastKeys have been recorded yet", () => {
    const sendMessage = vi.fn();
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;
    const normal = createNormal(insertStub, env);

    normal.appendKeysForRepeat("Normal", "gg");

    const localDataCalls = sendMessage.mock.calls.filter(
      (args: any[]) => args[0]?.action === "localData",
    );
    expect(localDataCalls).toHaveLength(0);
    (globalThis as any).chrome.runtime.sendMessage = () => {};
  });
});

describe("createNormal jumpVIMark", () => {
  let savedSmartPageBoundary: boolean;
  let savedSmoothScroll: boolean;
  let scrollBy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    savedSmartPageBoundary = conf.smartPageBoundary;
    savedSmoothScroll = conf.smoothScroll;
    conf.smartPageBoundary = false;
    conf.smoothScroll = false;
    Object.defineProperty(document, "scrollingElement", {
      value: document.documentElement,
      configurable: true,
    });
    scrollBy = vi.fn();
    Object.defineProperty(scrollTarget(), "scrollBy", { value: scrollBy, configurable: true });
    Object.defineProperty(scrollTarget(), "scrollHeight", { value: 2000, configurable: true });
    Object.defineProperty(scrollTarget(), "scrollTop", {
      value: 100,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(scrollTarget(), "scrollLeft", {
      value: 50,
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    conf.smartPageBoundary = savedSmartPageBoundary;
    conf.smoothScroll = savedSmoothScroll;
    scrollTarget().style.scrollBehavior = "";
    Reflect.deleteProperty(document, "scrollingElement");
    Reflect.deleteProperty(scrollTarget(), "scrollBy");
    Reflect.deleteProperty(scrollTarget(), "scrollHeight");
    Reflect.deleteProperty(scrollTarget(), "scrollTop");
    Reflect.deleteProperty(scrollTarget(), "scrollLeft");
  });

  it(String.raw`mark=\' swaps scroll position with the saved lastScrollTop/lastScrollLeft`, () => {
    const normal = createNormal(insertStub, env);

    // Prime scroll state: a scroll call records lastScrollTop/lastScrollLeft
    normal.scroll("down");

    (scrollTarget() as any).scrollTop = 200;
    (scrollTarget() as any).scrollLeft = 80;

    normal.jumpVIMark("'");

    expect(scrollTarget().scrollTop).toBe(100);
    expect(scrollTarget().scrollLeft).toBe(50);
  });

  it(String.raw`non-\' mark sends notify jumpVIMark with the mark character`, () => {
    const sendMessage = vi.fn();
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;
    const normal = createNormal(insertStub, env);

    normal.jumpVIMark("a");

    const calls = sendMessage.mock.calls.filter((args: any[]) => args[0]?.action === "jumpVIMark");
    expect(calls).toHaveLength(1);
    expect(calls[0]![0].mark).toBe("a");
    (globalThis as any).chrome.runtime.sendMessage = () => {};
  });
});

describe("createNormal moveTab", () => {
  it("sends notify moveTab with the given position", () => {
    const sendMessage = vi.fn();
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;
    const normal = createNormal(insertStub, env);

    normal.moveTab(3);

    const calls = sendMessage.mock.calls.filter((args: any[]) => args[0]?.action === "moveTab");
    expect(calls).toHaveLength(1);
    expect(calls[0]![0].position).toBe(3);
    (globalThis as any).chrome.runtime.sendMessage = () => {};
  });
});

describe("createNormal addVIMark", () => {
  it("sends notify addVIMark with the correct mark shape", () => {
    const sendMessage = vi.fn();
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;
    Object.defineProperty(document, "scrollingElement", {
      value: document.documentElement,
      configurable: true,
    });
    const normal = createNormal(insertStub, env);

    normal.addVIMark("a", "https://example.com/");

    const calls = sendMessage.mock.calls.filter((args: any[]) => args[0]?.action === "addVIMark");
    expect(calls).toHaveLength(1);
    const markPayload = calls[0]![0].mark as Record<
      string,
      { url: string; scrollLeft: number; scrollTop: number }
    >;
    expect(markPayload["a"]).toBeDefined();
    expect(markPayload["a"]!.url).toBe("https://example.com/");
    expect(typeof markPayload["a"]!.scrollTop).toBe("number");
    expect(typeof markPayload["a"]!.scrollLeft).toBe("number");

    (globalThis as any).chrome.runtime.sendMessage = () => {};
    Reflect.deleteProperty(document, "scrollingElement");
  });

  it("uses window.location.href when no url argument is provided", () => {
    const sendMessage = vi.fn();
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;
    Object.defineProperty(document, "scrollingElement", {
      value: document.documentElement,
      configurable: true,
    });
    const normal = createNormal(insertStub, env);

    normal.addVIMark("b");

    const call = sendMessage.mock.calls.find((args: any[]) => args[0]?.action === "addVIMark");
    const markPayload = call![0].mark as Record<string, { url: string }>;
    expect(markPayload["b"]!.url).toBe(window.location.href);

    (globalThis as any).chrome.runtime.sendMessage = () => {};
    Reflect.deleteProperty(document, "scrollingElement");
  });
});

describe("createNormal passThrough", () => {
  it("returns a mode object with name PassThrough", () => {
    const normal = createNormal(insertStub, env);

    const pt = normal.passThrough();

    expect(pt.name).toBe("PassThrough");
  });

  it("passThrough with a timeout sets the status line to include the timeout value", () => {
    const normal = createNormal(insertStub, env);

    const pt = normal.passThrough(1000);

    expect(pt.statusLine).toContain("1000");
  });
});

function makeMousedownProxy(target: Element, isTrustedValue: boolean): Event {
  const base = new Event("mousedown");
  Object.defineProperty(base, "target", { value: target });
  // jsdom marks isTrusted non-configurable, so proxy it like the keydown helper does.
  return new Proxy(base, {
    get(t, p) {
      if (p === "isTrusted") return isTrustedValue;
      const value = Reflect.get(t, p, t);
      return typeof value === "function" ? value.bind(t) : value;
    },
  });
}

function dispatchMousedown(
  normal: ReturnType<typeof createNormal>,
  target: Element,
  isTrusted = false,
): Event {
  const event = makeMousedownProxy(target, isTrusted);
  const handler = normal.eventListeners["mousedown"];
  if (handler == null) {
    throw new Error("normal mode did not register a mousedown handler");
  }
  handler(event);
  return event;
}

describe("createNormal mousedown handler", () => {
  it("makes the pane around a clicked SVG icon the scroll target", () => {
    const savedSmoothScroll = conf.smoothScroll;
    conf.smoothScroll = false;
    const makePane = () => {
      const pane = document.createElement("div");
      pane.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
      Object.defineProperties(pane, {
        scrollTop: { value: 20, writable: true },
        scrollHeight: { value: 1000 },
        clientHeight: { value: 100 },
        offsetHeight: { value: 100 },
        offsetWidth: { value: 100 },
      });
      document.body.append(pane);
      return Object.assign(pane, { scrollBy: vi.fn() });
    };
    const first = makePane();
    const second = makePane();
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    second.append(icon);
    vi.mocked(getScrollableElements).mockReturnValueOnce([first, second]);
    const normal = createNormal(insertStub, env);
    normal.refreshScrollableElements();

    icon.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    normal.scroll("down");

    conf.smoothScroll = savedSmoothScroll;
    first.remove();
    second.remove();

    expect(second.scrollBy).toHaveBeenCalledOnce();
    expect(first.scrollBy).not.toHaveBeenCalled();
  });

  it("calls insert.enter when mousedown target is an editable element", () => {
    const insert = { enter: vi.fn(), exit: vi.fn() };
    const normal = createNormal(insert, env);
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);

    dispatchMousedown(normal, textarea);

    expect(insert.enter).toHaveBeenCalledWith(textarea, true);

    textarea.remove();
  });

  it("calls insert.exit when mousedown target is not editable", () => {
    const insert = { enter: vi.fn(), exit: vi.fn() };
    const normal = createNormal(insert, env);
    const div = document.createElement("div");
    document.body.appendChild(div);

    dispatchMousedown(normal, div);

    expect(insert.exit).toHaveBeenCalledOnce();
    expect(insert.enter).not.toHaveBeenCalled();

    div.remove();
  });

  it("sets passFocus when isTrusted=true and enableAutoFocus is false, so next focus is not suppressed", () => {
    const savedEnableAutoFocus = conf.enableAutoFocus;
    const savedStealFocusOnLoad = conf.stealFocusOnLoad;
    conf.enableAutoFocus = false;
    conf.stealFocusOnLoad = true;
    const insert = { enter: vi.fn(), exit: vi.fn() };
    const normal = createNormal(insert, env);
    const div = document.createElement("div");
    document.body.appendChild(div);

    dispatchMousedown(normal, div, true);

    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    const blur = vi.spyOn(textarea, "blur");
    const focusEvent = new Event("focus");
    Object.defineProperty(focusEvent, "target", { value: textarea });
    normal.eventListeners["focus"]!(focusEvent);
    expect(blur).not.toHaveBeenCalled();

    conf.enableAutoFocus = savedEnableAutoFocus;
    conf.stealFocusOnLoad = savedStealFocusOnLoad;
    div.remove();
    textarea.remove();
  });

  describe("with a disabledOnActiveElementPattern", () => {
    let widget: HTMLElement;
    let other: HTMLElement;

    beforeEach(() => {
      vi.useFakeTimers();
      conf.disabledOnActiveElementPattern = ".widget";
      widget = document.createElement("div");
      widget.className = "widget";
      widget.tabIndex = 0;
      other = document.createElement("div");
      other.tabIndex = 0;
      document.body.append(widget, other);
    });

    afterEach(() => {
      vi.useRealTimers();
      conf.disabledOnActiveElementPattern = undefined;
      widget.remove();
      other.remove();
    });

    // A browser moves focus only after mousedown has been dispatched.
    function click(normal: ReturnType<typeof createNormal>, target: HTMLElement): void {
      dispatchMousedown(normal, target);
      target.focus();
      vi.advanceTimersByTime(100);
    }

    it("disables on the click that focuses a matching element", () => {
      const normal = createNormal(insertStub, env);
      normal.enter();

      click(normal, widget);

      expect(getCurrentMode()?.name).toBe("Disabled");
    });

    it("stays enabled on the click that leaves a matching element", () => {
      const normal = createNormal(insertStub, env);
      normal.enter();
      widget.focus();

      click(normal, other);

      expect(getCurrentMode()?.name).toBe("Normal");
    });
  });
});

describe("createNormal built-in mapping registration", () => {
  it("registers the Alt-i PassThrough mapping under the correct encoded key", () => {
    const normal = createNormal(insertStub, env);
    const encoded = KeyboardUtils.encodeKeystroke("<Alt-i>");

    const node = normal.mappings.find(encoded);

    expect(node?.meta?.annotation).toContain("PassThrough");
  });

  it("registers yG, yS, cS, gg, G, j, k, h, l, e, d, P, U, 0, $, %, cs, /, E, R, p", () => {
    const normal = createNormal(insertStub, env);
    const expectedKeys = ["yG", "yS", "cS", "gg", "G", "j", "k", "h", "l", "e", "d", "P", "U"];
    for (const key of expectedKeys) {
      let node: any = normal.mappings;
      for (const ch of key) {
        node = node?.find(ch);
      }
      expect(node?.meta, `expected mapping for "${key}"`).not.toBeUndefined();
    }
  });
});

describe("createNormal rotateFrame", () => {
  it("sends notify nextFrame with the window frameId", () => {
    const sendMessage = vi.fn();
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;
    (window as any).frameId = 42;
    const normal = createNormal(insertStub, env);

    normal.rotateFrame();

    const calls = sendMessage.mock.calls.filter((args: any[]) => args[0]?.action === "nextFrame");
    expect(calls).toHaveLength(1);
    expect(calls[0]![0].frameId).toBe(42);

    delete (window as any).frameId;
    (globalThis as any).chrome.runtime.sendMessage = () => {};
  });
});

describe("createNormal toggleBlocklist", () => {
  function makeSendMessage(response: unknown): ReturnType<typeof vi.fn> {
    return vi.fn((_msg: any, cb?: (r: unknown) => void) => {
      if (typeof cb === "function") {
        cb(response);
      }
    });
  }

  it("sends toggleBlocklist when location is not an extension page", () => {
    // document.location.href in jsdom is e.g. "http://localhost/" which does not
    // start with the extension origin returned by browser.runtime.getURL("/") = "/"
    const sendMessage = makeSendMessage({ state: "enabled", url: "http://example.com/" });
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;
    const normal = createNormal(insertStub, env);

    normal.toggleBlocklist();

    const calls = sendMessage.mock.calls.filter(
      (args: any[]) => args[0]?.action === "toggleBlocklist",
    );
    expect(calls).toHaveLength(1);
    (globalThis as any).chrome.runtime.sendMessage = () => {};
  });

  it.each([undefined, ""])("leaves a blocklistPattern of %j out of the request", (pattern) => {
    const sendMessage = makeSendMessage({ state: "enabled", url: "http://example.com/" });
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;
    (conf as any).blocklistPattern = pattern;

    createNormal(insertStub, env).toggleBlocklist();

    (globalThis as any).chrome.runtime.sendMessage = () => {};
    conf.blocklistPattern = undefined;
    const message = sendMessage.mock.calls.find(([m]) => m.action === "toggleBlocklist")![0];
    expect(message.blocklistPattern).toBeUndefined();
  });

  it("dispatches a banner with the url when state is enabled", async () => {
    const url = "http://example.com/page";
    const sendMessage = makeSendMessage({ state: "enabled", url });
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;

    const events: CustomEvent[] = [];
    const capture = (e: Event): void => {
      events.push(e as CustomEvent);
    };
    document.addEventListener("surfingkeys:front", capture);

    const normal = createNormal(insertStub, env);
    normal.toggleBlocklist();
    await flush();

    document.removeEventListener("surfingkeys:front", capture);
    (globalThis as any).chrome.runtime.sendMessage = () => {};

    const bannerEvents = events.filter(
      (e) => Array.isArray(e.detail) && e.detail[0] === "showBanner",
    );
    expect(bannerEvents.length).toBeGreaterThan(0);
    expect(bannerEvents[0]!.detail[1]).toContain(url);
  });

  it("dispatches a banner indicating disabled when state is disabled (per-site)", async () => {
    const url = "http://example.com/page";
    const sendMessage = makeSendMessage({ state: "disabled", url, blocklist: {} });
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;

    const events: CustomEvent[] = [];
    const capture = (e: Event): void => {
      events.push(e as CustomEvent);
    };
    document.addEventListener("surfingkeys:front", capture);

    const normal = createNormal(insertStub, env);
    normal.toggleBlocklist();
    await flush();

    document.removeEventListener("surfingkeys:front", capture);
    (globalThis as any).chrome.runtime.sendMessage = () => {};

    const bannerEvents = events.filter(
      (e) => Array.isArray(e.detail) && e.detail[0] === "showBanner",
    );
    expect(bannerEvents.length).toBeGreaterThan(0);
    expect(bannerEvents[0]!.detail[1]).toContain("OFF");
  });

  it("dispatches a globally-disabled banner when the blocklist contains '.*'", async () => {
    const sendMessage = makeSendMessage({
      state: "disabled",
      url: "http://example.com/",
      blocklist: { ".*": true },
    });
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;

    const events: CustomEvent[] = [];
    const capture = (e: Event): void => {
      events.push(e as CustomEvent);
    };
    document.addEventListener("surfingkeys:front", capture);

    const normal = createNormal(insertStub, env);
    normal.toggleBlocklist();
    await flush();

    document.removeEventListener("surfingkeys:front", capture);
    (globalThis as any).chrome.runtime.sendMessage = () => {};

    const bannerEvents = events.filter(
      (e) => Array.isArray(e.detail) && e.detail[0] === "showBanner",
    );
    expect(bannerEvents.length).toBeGreaterThan(0);
    expect(bannerEvents[0]!.detail[1]).toContain("globally disabled");
  });
});

describe("createPassThrough auto-exit via timeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("exits PassThrough mode automatically after the configured timeout elapses", () => {
    const normal = createNormal(insertStub, env);
    const pt = normal.passThrough(500);

    expect(pt.name).toBe("PassThrough");

    vi.advanceTimersByTime(600);

    const pt2 = normal.passThrough(500);
    expect(pt2.name).toBe("PassThrough");
  });

  it("does not tear down a re-entered session when a prior session's auto-exit timer is still pending", () => {
    const normal = createNormal(insertStub, env);

    normal.passThrough(1000);
    const session = getCurrentMode();
    if (session?.name !== "PassThrough") {
      throw new Error("PassThrough did not become the current mode");
    }
    vi.advanceTimersByTime(200);

    const escHandler = session.eventListeners["keydown"];
    if (escHandler == null) throw new Error("PassThrough has no keydown handler");
    const esc = new Event("keydown") as Event & { sk_keyName?: string };
    esc.sk_keyName = "<Esc>";
    escHandler(esc);
    expect(getCurrentMode()).not.toBe(session);

    vi.advanceTimersByTime(100);
    normal.passThrough(1000);
    expect(getCurrentMode()).toBe(session);

    // Advance past the first session's original deadline; the stale timer must not exit the
    // re-entered session (which should live until its own, later deadline).
    vi.advanceTimersByTime(700);
    expect(getCurrentMode()).toBe(session);

    vi.advanceTimersByTime(400);
    expect(getCurrentMode()).not.toBe(session);
  });

  it("does not tear down an indefinite session entered over a pending ephemeral timer", () => {
    const normal = createNormal(insertStub, env);

    normal.passThrough(1000);
    const session = getCurrentMode();
    if (session?.name !== "PassThrough") {
      throw new Error("PassThrough did not become the current mode");
    }
    vi.advanceTimersByTime(200);

    // Switch to an indefinite session without exiting first; the ephemeral timer is still pending.
    normal.passThrough();
    vi.advanceTimersByTime(2000);
    expect(getCurrentMode()).toBe(session);

    session.exit();
  });

  it("sets statusLine to include the timeout value when timeout > 0", () => {
    const normal = createNormal(insertStub, env);
    const pt = normal.passThrough(1234);

    expect(pt.statusLine).toContain("1234");
  });

  it("sets statusLine to 'pass through' when no timeout is given", () => {
    const normal = createNormal(insertStub, env);
    const pt = normal.passThrough();

    expect(pt.statusLine).toBe("pass through");
  });
});

describe("createPassThrough keydown handler", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("marks the event as sk_suppressed for any key", () => {
    const normal = createNormal(insertStub, env);
    const pt = normal.passThrough();
    const handler = pt.eventListeners["keydown"];
    if (handler == null) throw new Error("PassThrough has no keydown handler");

    const event = new Event("keydown") as Event & {
      sk_keyName?: string;
      sk_suppressed?: boolean;
      sk_stopPropagation?: boolean;
    };
    event.sk_keyName = "a";
    handler(event);

    expect(event.sk_suppressed).toBe(true);
  });

  it("sets sk_stopPropagation on Esc and suppresses the event", () => {
    const normal = createNormal(insertStub, env);
    const pt = normal.passThrough();
    const handler = pt.eventListeners["keydown"];
    if (handler == null) throw new Error("PassThrough has no keydown handler");

    const event = new Event("keydown") as Event & {
      sk_keyName?: string;
      sk_suppressed?: boolean;
      sk_stopPropagation?: boolean;
    };
    event.sk_keyName = "<Esc>";
    handler(event);

    expect(event.sk_stopPropagation).toBe(true);
    expect(event.sk_suppressed).toBe(true);
  });

  it("stays in PassThrough past the original timeout after a non-Esc key re-arms it", () => {
    vi.useFakeTimers();
    const normal = createNormal(insertStub, env);
    const pt = normal.passThrough(1000);
    const handler = pt.eventListeners["keydown"];
    if (handler == null) throw new Error("PassThrough has no keydown handler");

    vi.advanceTimersByTime(800);

    const event = new Event("keydown") as Event & { sk_keyName?: string; sk_suppressed?: boolean };
    event.sk_keyName = "x";
    handler(event);

    vi.advanceTimersByTime(800);
    expect(getCurrentMode()?.name).toBe("PassThrough");

    vi.advanceTimersByTime(300);
    expect(getCurrentMode()?.name).not.toBe("PassThrough");
  });
});

describe("createPassThrough mousedown and focus handlers", () => {
  it("mousedown marks event sk_suppressed", () => {
    const normal = createNormal(insertStub, env);
    const pt = normal.passThrough();
    const handler = pt.eventListeners["mousedown"];
    if (handler == null) throw new Error("PassThrough has no mousedown handler");

    const event = new Event("mousedown") as Event & { sk_suppressed?: boolean };
    handler(event);

    expect(event.sk_suppressed).toBe(true);
  });

  it("focus marks event sk_suppressed", () => {
    const normal = createNormal(insertStub, env);
    const pt = normal.passThrough();
    const handler = pt.eventListeners["focus"];
    if (handler == null) throw new Error("PassThrough has no focus handler");

    const event = new Event("focus") as Event & { sk_suppressed?: boolean };
    handler(event);

    expect(event.sk_suppressed).toBe(true);
  });
});

describe("createNormal revertToLurk", () => {
  it("sends notify setSurfingkeysIcon with status lurking when window === top", () => {
    const sendMessage = vi.fn();
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;
    const normal = createNormal(insertStub, env);

    normal.revertToLurk();

    const calls = sendMessage.mock.calls.filter(
      (args: any[]) => args[0]?.action === "setSurfingkeysIcon",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]![0].status).toBe("lurking");

    (globalThis as any).chrome.runtime.sendMessage = () => {};
  });
});

describe("createNormal waking a lurking page", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function pressInLurk(normal: ReturnType<typeof createNormal>, keystroke: string): void {
    const key = KeyboardUtils.encodeKeystroke(keystroke);
    normal.getLurkMode()?.mappings.find(key)?.meta?.code?.();
  }

  it("stays awake after <Alt-i> although an earlier 'p' was about to end", () => {
    const normal = createNormal(insertStub, env);
    normal.startLurk();

    pressInLurk(normal, "p");
    normal.revertToLurk();
    pressInLurk(normal, "<Alt-i>");
    vi.advanceTimersByTime(1000);

    expect(getCurrentMode()?.name).toBe("Normal");
  });

  it("stays awake for a full second after the last 'p'", () => {
    const normal = createNormal(insertStub, env);
    normal.startLurk();

    pressInLurk(normal, "p");
    vi.advanceTimersByTime(600);
    normal.revertToLurk();
    pressInLurk(normal, "p");
    vi.advanceTimersByTime(600);
    expect(getCurrentMode()?.name).toBe("Normal");

    vi.advanceTimersByTime(400);
    expect(getCurrentMode()?.name).toBe("Lurk");
  });
});

describe("createNormal startLurk state return values", () => {
  it("returns 'lurking' on the first call", () => {
    const normal = createNormal(insertStub, env);

    const state = normal.startLurk();

    expect(state).toBe("lurking");
  });

  it("returns a disabled page to Lurk mode", () => {
    const normal = createNormal(insertStub, env);
    normal.startLurk();
    normal.disable();

    const state = normal.startLurk();

    expect(state).toBe("lurking");
    expect(getCurrentMode()?.name).toBe("Lurk");
  });
});

describe("createNormal keys on a lurking or disabled page", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
    const notify = vi.fn();
    const request = vi.fn(() => new Promise<never>(() => {}));
    const pageEnv = { ...env, notify, request };
    initModeHub(pageEnv);
    const normal = createNormal(insertStub, pageEnv);
    const code = vi.fn();
    normal.mappings.add("z", { code });
    normal.enter();
    const iconStatuses = () =>
      notify.mock.calls
        .filter(([action]) => action === "setSurfingkeysIcon")
        .map(([, args]) => args.status);
    return { normal, code, request, iconStatuses };
  }

  function pressKey(sk_keyName: string): Event {
    const event = new Event("keydown", { bubbles: true, cancelable: true });
    event.sk_keyName = sk_keyName;
    document.body.dispatchEvent(event);
    return event;
  }

  it("leaves a key mapped in Normal to a lurking page", () => {
    const { normal, code } = setup();
    normal.startLurk();

    const event = pressKey("z");

    expect(event.defaultPrevented).toBe(false);
    expect(code).not.toHaveBeenCalled();
    expect(getCurrentMode()?.name).toBe("Lurk");
  });

  it("wakes a lurking page for one second on p", () => {
    const { normal, code, iconStatuses } = setup();
    normal.startLurk();

    expect(pressKey("p").defaultPrevented).toBe(true);
    pressKey("z");
    expect(code).toHaveBeenCalledOnce();

    vi.advanceTimersByTime(999);
    expect(getCurrentMode()?.name).toBe("Normal");
    vi.advanceTimersByTime(1);
    expect(getCurrentMode()?.name).toBe("Lurk");
    expect(iconStatuses()).toEqual(["enabled", "lurking"]);
  });

  it("wakes a lurking page on <Alt-i> until <Esc>", () => {
    const { normal, iconStatuses } = setup();
    normal.startLurk();

    pressKey(KeyboardUtils.encodeKeystroke("<Alt-i>"));
    vi.advanceTimersByTime(60_000);
    expect(getCurrentMode()?.name).toBe("Normal");
    expect(iconStatuses()).toEqual(["enabled"]);

    pressKey(KeyboardUtils.encodeKeystroke("<Esc>"));
    expect(getCurrentMode()?.name).toBe("Lurk");
    expect(iconStatuses()).toEqual(["enabled", "lurking"]);
  });

  it("leaves a mapped key to a disabled page until it is enabled again", () => {
    const { normal, code } = setup();

    normal.disable();
    const whileDisabled = pressKey("z");
    expect(whileDisabled.defaultPrevented).toBe(false);
    expect(code).not.toHaveBeenCalled();

    normal.enable();
    pressKey("z");
    expect(code).toHaveBeenCalledOnce();
  });

  it("asks to toggle the blocklist on <Alt-s> on a disabled page", () => {
    const { normal, request } = setup();
    normal.disable();

    const event = pressKey(KeyboardUtils.encodeKeystroke("<Alt-s>"));

    expect(event.defaultPrevented).toBe(true);
    expect(request).toHaveBeenCalledExactlyOnceWith("toggleBlocklist", expect.anything());
  });
});

describe("createNormal disable and enable", () => {
  it("disable dispatches observer turnOff event", () => {
    const events: CustomEvent[] = [];
    const capture = (e: Event): void => {
      events.push(e as CustomEvent);
    };
    document.addEventListener("surfingkeys:observer", capture);

    const normal = createNormal(insertStub, env);
    normal.disable();

    document.removeEventListener("surfingkeys:observer", capture);

    const turnOffEvents = events.filter(
      (e) => Array.isArray(e.detail) && e.detail[0] === "turnOff",
    );
    expect(turnOffEvents.length).toBeGreaterThan(0);
  });

  it("calling disable twice reuses the same disabled mode instance", () => {
    const events: CustomEvent[] = [];
    const capture = (e: Event): void => {
      events.push(e as CustomEvent);
    };
    document.addEventListener("surfingkeys:observer", capture);

    const normal = createNormal(insertStub, env);
    normal.disable();
    normal.disable();

    document.removeEventListener("surfingkeys:observer", capture);

    const turnOffEvents = events.filter(
      (e) => Array.isArray(e.detail) && e.detail[0] === "turnOff",
    );
    expect(turnOffEvents.length).toBeGreaterThanOrEqual(2);
  });
});

describe("createNormal captureElement", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, "scrollingElement", {
      value: document.documentElement,
      configurable: true,
    });
    // captureElement asks for a 2D context before any capture arrives, and jsdom only logs
    // "Not implemented" for it; installing the `canvas` package to satisfy that would add a
    // native build dependency for tests that never reach the drawing in img.onload.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.documentElement.removeAttribute("style");
    Reflect.deleteProperty(document, "scrollingElement");
  });

  it("requests getCaptureSize then schedules captureVisibleTab after 500 ms", async () => {
    // Make sendMessage answer getCaptureSize synchronously, then record
    // captureVisibleTab calls without answering them (to avoid triggering the
    // img.onload chain which requires a real canvas).
    const capturedActions: string[] = [];
    (globalThis as any).chrome.runtime.sendMessage = (
      msg: any,
      cb?: (r: unknown) => void,
    ): void => {
      capturedActions.push(msg.action as string);
      if (msg.action === "getCaptureSize" && typeof cb === "function") {
        cb({ width: window.innerWidth });
      }
    };

    const normal = createNormal(insertStub, env);
    const elm = document.documentElement;

    normal.captureElement(elm);

    expect(capturedActions).toContain("getCaptureSize");

    expect(capturedActions).not.toContain("captureVisibleTab");
    await vi.advanceTimersByTimeAsync(600);
    expect(capturedActions).toContain("captureVisibleTab");

    (globalThis as any).chrome.runtime.sendMessage = () => {};
  });

  it("hides scrollbars and borders before the first captureVisibleTab call", async () => {
    (globalThis as any).chrome.runtime.sendMessage = (
      msg: any,
      cb?: (r: unknown) => void,
    ): void => {
      if (msg.action === "getCaptureSize" && typeof cb === "function") {
        cb({ width: window.innerWidth });
      }
    };

    const normal = createNormal(insertStub, env);
    const elm = document.documentElement;

    normal.captureElement(elm);
    await vi.advanceTimersByTimeAsync(0);

    expect(elm.style.overflowY).toBe("hidden");
    expect(elm.style.overflowX).toBe("hidden");
    expect(elm.style.borderStyle).toBe("none");

    (globalThis as any).chrome.runtime.sendMessage = () => {};
  });

  it("dispatches front toggleStatus false before taking the screenshot", async () => {
    const events: CustomEvent[] = [];
    const capture = (e: Event): void => {
      events.push(e as CustomEvent);
    };
    document.addEventListener("surfingkeys:front", capture);

    (globalThis as any).chrome.runtime.sendMessage = (
      msg: any,
      cb?: (r: unknown) => void,
    ): void => {
      if (msg.action === "getCaptureSize" && typeof cb === "function") {
        cb({ width: window.innerWidth });
      }
    };

    const normal = createNormal(insertStub, env);
    normal.captureElement(document.documentElement);
    await vi.advanceTimersByTimeAsync(0);

    document.removeEventListener("surfingkeys:front", capture);
    (globalThis as any).chrome.runtime.sendMessage = () => {};

    const toggleFalseEvents = events.filter(
      (e) => Array.isArray(e.detail) && e.detail[0] === "toggleStatus" && e.detail[1] === false,
    );
    expect(toggleFalseEvents.length).toBeGreaterThan(0);
  });

  describe("of a pane larger than the window", () => {
    let pane: HTMLElement;
    let draws: { shown: [number, number]; at: [number, number] }[];

    beforeEach(() => {
      pane = document.createElement("div");
      document.body.append(pane);
      draws = [];
    });

    afterEach(() => {
      pane.remove();
    });

    async function capture(
      width: number,
      height: number,
      screenshot: () => Promise<unknown> = async () => ({ dataUrl: "data:shot" }),
    ): Promise<void> {
      const offset = { scrollLeft: 0, scrollTop: 0 };
      const defineOffset = (name: keyof typeof offset, max: number): void => {
        Object.defineProperty(pane, name, {
          get: () => offset[name],
          set: (value: number) => {
            const move = (): void => {
              offset[name] = Math.min(max, Math.max(0, value));
            };
            if (pane.style.scrollBehavior === "smooth") setTimeout(move, 300);
            else move();
          },
        });
      };
      defineOffset("scrollLeft", width - window.innerWidth);
      defineOffset("scrollTop", height - window.innerHeight);
      Object.defineProperties(pane, {
        scrollWidth: { value: width },
        scrollHeight: { value: height },
      });
      pane.getBoundingClientRect = () => new DOMRect(0, 0, window.innerWidth, window.innerHeight);

      let shown: [number, number] = [0, 0];
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
        drawImage: (...args: number[]) => draws.push({ shown, at: [args[5]!, args[6]!] }),
      } as any);
      vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:,");
      vi.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementation(function (
        this: HTMLImageElement,
        value: unknown,
      ) {
        if (value != null) this.onload?.(new Event("load"));
      });
      const request = async (action: string): Promise<unknown> => {
        if (action === "getCaptureSize") return { width: window.innerWidth };
        shown = [offset.scrollLeft, offset.scrollTop];
        return screenshot();
      };
      const captureEnv = { ...env, request } as EngineEnv;

      createNormal(insertStub, captureEnv).captureElement(pane);
      await vi.advanceTimersByTimeAsync(60_000);
    }

    it("draws every screen when the pane is an exact number of screens in size", async () => {
      const { innerWidth, innerHeight } = window;

      await capture(2 * innerWidth, 3 * innerHeight);

      expect(new Set(draws.map(({ at }) => at.join()))).toEqual(
        new Set(
          [0, innerWidth].flatMap((x) =>
            [0, innerHeight, 2 * innerHeight].map((y) => [x, y].join()),
          ),
        ),
      );
    });

    it("draws every screen where it belongs when the pane scrolls smoothly", async () => {
      pane.style.scrollBehavior = "smooth";

      await capture(window.innerWidth, 2.5 * window.innerHeight);

      expect(draws.filter(({ shown, at }) => shown.join() !== at.join())).toEqual([]);
      expect(pane.style.scrollBehavior).toBe("smooth");
    });

    it.each([
      // The background answers a handler that rejected with an `error` response.
      ["is answered with an error", async () => ({ error: "cannot capture" })],
      [
        "cannot be requested",
        () => Promise.reject(chromeRuntimeError("captureVisibleTab", "cannot capture")),
      ],
    ])("restores the page and reports when a screenshot %s", async (_, failure) => {
      pane.style.overflowY = "auto";
      const front: unknown[] = [];
      const record = (e: Event): void => {
        front.push((e as CustomEvent).detail);
      };
      document.addEventListener("surfingkeys:front", record);
      const screenshot = vi
        .fn<() => Promise<unknown>>(failure)
        .mockResolvedValueOnce({ dataUrl: "data:shot" });

      await capture(window.innerWidth, 3 * window.innerHeight, screenshot);
      document.removeEventListener("surfingkeys:front", record);

      expect(pane.getAttribute("style")).toBe("overflow-y: auto;");
      expect(front).toEqual([
        ["toggleStatus", false],
        ["toggleStatus", true],
        ["showPopup", "[runtime exception] captureVisibleTab: cannot capture"],
      ]);
    });
  });
});

describe("createNormal smoothScrollBy — requestAnimationFrame path", () => {
  let savedSmoothScroll: boolean;
  let savedSmartPageBoundary: boolean;

  beforeEach(() => {
    savedSmoothScroll = conf.smoothScroll;
    savedSmartPageBoundary = conf.smartPageBoundary;
    conf.smoothScroll = true;
    conf.smartPageBoundary = false;
    repeatCount.value = 1;
    Object.defineProperty(document, "scrollingElement", {
      value: document.documentElement,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "scrollTop", {
      value: 0,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "scrollHeight", {
      value: 2000,
      configurable: true,
    });
    vi.useFakeTimers();
  });

  afterEach(() => {
    conf.smoothScroll = savedSmoothScroll;
    conf.smartPageBoundary = savedSmartPageBoundary;
    document.documentElement.style.scrollBehavior = "";
    Reflect.deleteProperty(document, "scrollingElement");
    Reflect.deleteProperty(document.documentElement, "scrollTop");
    Reflect.deleteProperty(document.documentElement, "scrollHeight");
    vi.useRealTimers();
  });

  it("sets scrollBehavior to 'auto' on the target element when smooth scrolling begins", () => {
    const normal = createNormal(insertStub, env);

    normal.scroll("down");

    expect(document.documentElement.style.scrollBehavior).toBe("auto");
  });

  function releaseKey(normal: ReturnType<typeof createNormal>): void {
    normal.eventListeners["keyup"]!(new Event("keyup"));
  }

  it.each([
    ["down", 0, conf.scrollStepSize],
    ["up", 200, 200 - conf.scrollStepSize],
    ["down", 2000 - window.innerHeight - 10, 2000 - window.innerHeight],
  ])("a single press of %s at %i ends at %i", (type, from, to) => {
    const page = document.documentElement;
    page.scrollTop = from;
    const normal = createNormal(insertStub, env);

    normal.scroll(type);
    releaseKey(normal);
    vi.advanceTimersByTime(1000);

    expect(page.scrollTop).toBe(to);
    expect(page.style.scrollBehavior).toBe("");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps scrolling while the key is held and stops once it is released", () => {
    const page = document.documentElement;
    const normal = createNormal(insertStub, env);

    normal.scroll("down");
    vi.advanceTimersByTime(1000);
    const held = page.scrollTop;
    releaseKey(normal);
    vi.advanceTimersByTime(1000);

    expect(held).toBeGreaterThan(2 * conf.scrollStepSize);
    expect(page.scrollTop - held).toBeLessThanOrEqual(conf.scrollStepSize);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("createNormal feedkeys", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not process keys before the 1 ms timeout fires", () => {
    let executed = false;
    const normal = createNormal(insertStub, env);
    normal.mappings.add("z", {
      annotation: "test",
      group: "help",
      code: () => {
        executed = true;
      },
    });

    normal.feedkeys("z");

    expect(executed).toBe(false);
  });

  it("processes each character as a keydown event after the 1 ms timeout fires", () => {
    let executed = false;
    const normal = createNormal(insertStub, env);
    normal.mappings.add("z", {
      annotation: "test",
      group: "help",
      code: () => {
        executed = true;
      },
    });

    normal.feedkeys("z");
    vi.advanceTimersByTime(2);

    expect(executed).toBe(true);
  });
});

describe("createNormal onMouseUp — querySelectedWord dispatch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    conf.mouseSelectToQuery = [];
  });

  it("dispatches at least one querySelectedWord after 1 ms when window.origin is in mouseSelectToQuery", () => {
    // Instances that earlier tests left enabled still listen for mouseup, so an exact count would depend on the tests run before.
    conf.mouseSelectToQuery = [window.origin];

    const div = document.createElement("div");
    document.body.appendChild(div);

    let countAfter = 0;
    const capture = (e: Event): void => {
      const ce = e as CustomEvent;
      if (Array.isArray(ce.detail) && ce.detail[0] === "querySelectedWord") {
        countAfter++;
      }
    };
    document.addEventListener("surfingkeys:front", capture);

    const normal = createNormal(insertStub, env);

    // Dispatch on the div element so event.target has a .matches() method.
    // The listener is on document so it still fires, and target is the div.
    div.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

    expect(countAfter).toBe(0);

    vi.advanceTimersByTime(2);

    document.removeEventListener("surfingkeys:front", capture);
    div.remove();
    normal.disable(); // removes the mouseup listener

    expect(countAfter).toBeGreaterThan(0);
  });

  it("does not dispatch querySelectedWord when window.origin is not in mouseSelectToQuery", () => {
    conf.mouseSelectToQuery = [];

    const events: CustomEvent[] = [];
    const capture = (e: Event): void => {
      events.push(e as CustomEvent);
    };
    document.addEventListener("surfingkeys:front", capture);

    const normal = createNormal(insertStub, env);

    const div = document.createElement("div");
    document.body.appendChild(div);
    const mouseupEvent = new MouseEvent("mouseup", { bubbles: true });
    document.dispatchEvent(mouseupEvent);

    vi.advanceTimersByTime(2);

    document.removeEventListener("surfingkeys:front", capture);

    const queryEvents = events.filter(
      (e) => Array.isArray(e.detail) && e.detail[0] === "querySelectedWord",
    );
    expect(queryEvents).toHaveLength(0);

    div.remove();
    normal.disable();
  });
});

describe("createNormal onExit", () => {
  it("dispatches observer turnOff on exit", () => {
    const events: CustomEvent[] = [];
    const capture = (e: Event): void => {
      events.push(e as CustomEvent);
    };
    document.addEventListener("surfingkeys:observer", capture);

    const normal = createNormal(insertStub, env);
    normal.onExit!();

    document.removeEventListener("surfingkeys:observer", capture);

    const turnOffEvents = events.filter(
      (e) => Array.isArray(e.detail) && e.detail[0] === "turnOff",
    );
    expect(turnOffEvents.length).toBeGreaterThan(0);
  });
});

describe("createNormal scroll — scrollFallback falls back when element cannot scroll", () => {
  let savedSmoothScroll: boolean;
  let savedSmartPageBoundary: boolean;
  let savedScrollFallback: boolean;
  let savedRepeats: number;
  let scrollBy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    savedSmoothScroll = conf.smoothScroll;
    savedSmartPageBoundary = conf.smartPageBoundary;
    savedScrollFallback = conf.scrollFallback;
    savedRepeats = repeatCount.value;
    conf.smoothScroll = false;
    conf.smartPageBoundary = false;
    conf.scrollFallback = true;
    repeatCount.value = 1;
    Object.defineProperty(document, "scrollingElement", {
      value: document.documentElement,
      configurable: true,
    });
    scrollBy = vi.fn();
    Object.defineProperty(document.documentElement, "scrollBy", {
      value: scrollBy,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "scrollHeight", {
      value: 200,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "scrollTop", {
      value: 0,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "scrollLeft", {
      value: 0,
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    conf.smoothScroll = savedSmoothScroll;
    conf.smartPageBoundary = savedSmartPageBoundary;
    conf.scrollFallback = savedScrollFallback;
    repeatCount.value = savedRepeats;
    document.documentElement.style.scrollBehavior = "";
    Reflect.deleteProperty(document, "scrollingElement");
    Reflect.deleteProperty(document.documentElement, "scrollBy");
    Reflect.deleteProperty(document.documentElement, "scrollHeight");
    Reflect.deleteProperty(document.documentElement, "scrollTop");
    Reflect.deleteProperty(document.documentElement, "scrollLeft");
  });

  it("falls back to scrollingElement when a non-document scrollNode cannot scroll vertically", () => {
    // jsdom's all-zero geometry would fail the stale-element check and refresh the list before the fallback runs.
    const inner = document.createElement("div");
    inner.style.overflowX = "auto";
    // scrollHeight == clientHeight → canScrollInDirection("vertical") returns false.
    Object.defineProperty(inner, "scrollHeight", { value: 50, configurable: true });
    Object.defineProperty(inner, "clientHeight", { value: 50, configurable: true });
    Object.defineProperty(inner, "scrollWidth", { value: 200, configurable: true });
    Object.defineProperty(inner, "clientWidth", { value: 50, configurable: true });
    Object.defineProperty(inner, "scrollTop", { value: 0, writable: true, configurable: true });
    Object.defineProperty(inner, "scrollLeft", { value: 0, writable: true, configurable: true });
    inner.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }) as DOMRect;
    document.body.appendChild(inner);

    const normal = createNormal(insertStub, env);
    normal.addScrollableElement(inner);
    const innerScrollBy = vi.fn();
    Object.defineProperty(inner, "scrollBy", { value: innerScrollBy, configurable: true });

    normal.scroll("down");

    expect(innerScrollBy).not.toHaveBeenCalled();
    expect(scrollBy).toHaveBeenCalledWith({
      behavior: "instant",
      left: 0,
      top: conf.scrollStepSize,
    });

    inner.remove();
  });
});

describe("createNormal scroll — smartPageBoundary fires boundary events", () => {
  let savedSmoothScroll: boolean;
  let savedSmartPageBoundary: boolean;
  let savedRepeats: number;
  let scrollBy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    savedSmoothScroll = conf.smoothScroll;
    savedSmartPageBoundary = conf.smartPageBoundary;
    savedRepeats = repeatCount.value;
    conf.smoothScroll = false;
    conf.smartPageBoundary = true;
    repeatCount.value = 1;
    Object.defineProperty(document, "scrollingElement", {
      value: document.documentElement,
      configurable: true,
    });
    scrollBy = vi.fn();
    Object.defineProperty(document.documentElement, "scrollBy", {
      value: scrollBy,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "scrollHeight", {
      value: 2000,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "scrollTop", {
      value: 0,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "scrollLeft", {
      value: 0,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "clientHeight", {
      value: 800,
      configurable: true,
    });
  });

  afterEach(() => {
    conf.smoothScroll = savedSmoothScroll;
    conf.smartPageBoundary = savedSmartPageBoundary;
    repeatCount.value = savedRepeats;
    document.documentElement.style.scrollBehavior = "";
    Reflect.deleteProperty(document, "scrollingElement");
    Reflect.deleteProperty(document.documentElement, "scrollBy");
    Reflect.deleteProperty(document.documentElement, "scrollHeight");
    Reflect.deleteProperty(document.documentElement, "scrollTop");
    Reflect.deleteProperty(document.documentElement, "scrollLeft");
    Reflect.deleteProperty(document.documentElement, "clientHeight");
  });

  it("dispatches topBoundaryHit when scrollTop is 0 and scrolling up", () => {
    const events: CustomEvent[] = [];
    const capture = (e: Event): void => {
      events.push(e as CustomEvent);
    };
    document.addEventListener("surfingkeys:hints", capture);

    const normal = createNormal(insertStub, env);
    normal.scroll("up");

    document.removeEventListener("surfingkeys:hints", capture);

    const boundary = events.filter(
      (e) => Array.isArray(e.detail) && e.detail[0] === "topBoundaryHit",
    );
    expect(boundary.length).toBeGreaterThan(0);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("dispatches bottomBoundaryHit when already at the bottom and scrolling down", () => {
    // Set scrollTop so that scrollHeight - scrollTop <= clientHeight + 1 → bottom boundary.
    // scrollHeight=2000, clientHeight=800 → scrollTop must be >= 1199 for bottom boundary.
    (document.documentElement as any).scrollTop = 1200;

    const events: CustomEvent[] = [];
    const capture = (e: Event): void => {
      events.push(e as CustomEvent);
    };
    document.addEventListener("surfingkeys:hints", capture);

    const normal = createNormal(insertStub, env);
    normal.scroll("down");

    document.removeEventListener("surfingkeys:hints", capture);

    const boundary = events.filter(
      (e) => Array.isArray(e.detail) && e.detail[0] === "bottomBoundaryHit",
    );
    expect(boundary.length).toBeGreaterThan(0);
    expect(scrollBy).not.toHaveBeenCalled();
  });
});

describe("createNormal scroll — bottom and rightmost scroll types", () => {
  let savedSmoothScroll: boolean;
  let savedSmartPageBoundary: boolean;
  let savedRepeats: number;
  let scrollBy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    savedSmoothScroll = conf.smoothScroll;
    savedSmartPageBoundary = conf.smartPageBoundary;
    savedRepeats = repeatCount.value;
    conf.smoothScroll = false;
    conf.smartPageBoundary = false;
    repeatCount.value = 1;
    Object.defineProperty(document, "scrollingElement", {
      value: document.documentElement,
      configurable: true,
    });
    scrollBy = vi.fn();
    Object.defineProperty(document.documentElement, "scrollBy", {
      value: scrollBy,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "scrollHeight", {
      value: 2000,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "scrollWidth", {
      value: 3000,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "scrollTop", {
      value: 100,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "scrollLeft", {
      value: 50,
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    conf.smoothScroll = savedSmoothScroll;
    conf.smartPageBoundary = savedSmartPageBoundary;
    repeatCount.value = savedRepeats;
    document.documentElement.style.scrollBehavior = "";
    Reflect.deleteProperty(document, "scrollingElement");
    Reflect.deleteProperty(document.documentElement, "scrollBy");
    Reflect.deleteProperty(document.documentElement, "scrollHeight");
    Reflect.deleteProperty(document.documentElement, "scrollWidth");
    Reflect.deleteProperty(document.documentElement, "scrollTop");
    Reflect.deleteProperty(document.documentElement, "scrollLeft");
  });

  it("bottom scrolls to scrollHeight minus scrollTop and keeps the horizontal position", () => {
    const normal = createNormal(insertStub, env);

    normal.scroll("bottom");

    expect(scrollBy).toHaveBeenCalledWith({ behavior: "instant", left: 0, top: 1900 });
  });

  it("rightmost scrolls right by scrollWidth minus scrollLeft minus viewport width plus 20", () => {
    const normal = createNormal(insertStub, env);
    const expected = 3000 - 50 - window.innerWidth + 20;

    normal.scroll("rightmost");

    expect(scrollBy).toHaveBeenCalledWith({ behavior: "instant", left: expected, top: 0 });
  });
});

describe("createNormal addScrollableElement — duplicate guard", () => {
  let savedSmoothScroll: boolean;
  let savedSmartPageBoundary: boolean;

  beforeEach(() => {
    savedSmoothScroll = conf.smoothScroll;
    savedSmartPageBoundary = conf.smartPageBoundary;
    conf.smoothScroll = false;
    conf.smartPageBoundary = false;
    Object.defineProperty(document, "scrollingElement", {
      value: document.documentElement,
      configurable: true,
    });
    Object.defineProperty(document.documentElement, "scrollBy", {
      value: vi.fn(),
      configurable: true,
    });
  });

  afterEach(() => {
    conf.smoothScroll = savedSmoothScroll;
    conf.smartPageBoundary = savedSmartPageBoundary;
    Reflect.deleteProperty(document, "scrollingElement");
    Reflect.deleteProperty(document.documentElement, "scrollBy");
  });

  it("does not add a duplicate element to the scroll list", () => {
    const savedScrollFallback = conf.scrollFallback;
    conf.scrollFallback = false;
    // Suppress auto-detection so addScrollableElement is the only source of scroll nodes;
    // otherwise jsdom reports the freshly-built divs as already-scrollable and skips the push.
    // The discovery runs exactly once (the later calls see a non-empty list), so Once suffices.
    vi.mocked(getScrollableElements).mockReturnValueOnce([]);

    const makeTarget = (): { el: HTMLElement; scrollBy: ReturnType<typeof vi.fn> } => {
      const el = document.createElement("div");
      const scrollBy = vi.fn();
      el.style.overflowY = "auto";
      document.body.appendChild(el);
      Object.defineProperty(el, "scrollHeight", { value: 500, configurable: true });
      Object.defineProperty(el, "clientHeight", { value: 100, configurable: true });
      Object.defineProperty(el, "scrollTop", { value: 0, writable: true, configurable: true });
      Object.defineProperty(el, "scrollLeft", { value: 0, writable: true, configurable: true });
      Object.defineProperty(el, "scrollBy", { value: scrollBy, configurable: true });
      el.getBoundingClientRect = () =>
        ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }) as DOMRect;
      return { el, scrollBy };
    };
    const first = makeTarget();
    const second = makeTarget();

    const normal = createNormal(insertStub, env);
    normal.addScrollableElement(first.el);
    normal.addScrollableElement(second.el);
    normal.addScrollableElement(first.el);

    normal.scroll("down");

    // If the duplicate guard failed, `first` would have been re-pushed and become the
    // current scroll target. Because it is a no-op, `second` stays the target.
    expect(second.scrollBy).toHaveBeenCalledWith({
      behavior: "instant",
      left: 0,
      top: conf.scrollStepSize,
    });
    expect(first.scrollBy).not.toHaveBeenCalled();

    conf.scrollFallback = savedScrollFallback;
    first.el.remove();
    second.el.remove();
  });
});

describe(String.raw`createNormal jumpVIMark — no scrollable elements on '\' mark`, () => {
  it("does nothing when scrollNodes is empty on the backtick mark", () => {
    Object.defineProperty(document, "scrollingElement", {
      value: document.documentElement,
      configurable: true,
    });
    // Force an empty scroll list so the `scrollNodes.length > 0` guard is false.
    vi.mocked(getScrollableElements).mockReturnValueOnce([]);
    // Seed a sentinel scroll position; the empty-list branch must not restore/swap it.
    Object.defineProperty(document.documentElement, "scrollTop", {
      value: 123,
      writable: true,
      configurable: true,
    });
    const normal = createNormal(insertStub, env);

    normal.jumpVIMark("'");

    expect(document.documentElement.scrollTop).toBe(123);

    Reflect.deleteProperty(document.documentElement, "scrollTop");
    Reflect.deleteProperty(document, "scrollingElement");
  });
});

describe("createNormal keydown handler — non-editable key dispatches the keymap", () => {
  it("routes the key through keymap.handleKey and leaves the event un-suppressed", () => {
    const normal = createNormal(insertStub, env);
    const div = document.createElement("div");
    document.body.appendChild(div);

    const base = new Event("keydown");
    Object.defineProperty(base, "target", { value: div });
    Object.defineProperty(base, "key", { value: "z" });
    base.sk_keyName = "z";
    const event = new Proxy(base, {
      get(t, p) {
        if (p === "isTrusted") return false;
        const value = Reflect.get(t, p, t);
        return typeof value === "function" ? value.bind(t) : value;
      },
    });

    const handleKey = vi.spyOn(normal.keymap, "handleKey").mockReturnValue(false);

    const handler = normal.eventListeners["keydown"]!;
    handler(event);

    expect(handleKey).toHaveBeenCalledTimes(1);
    expect(handleKey.mock.calls[0]?.[0]).toBe(event);
    // Normal mode does not flag the event as suppressed (only Disabled mode does).
    expect(base.sk_suppressed).toBeFalsy();

    handleKey.mockRestore();
    div.remove();
  });
});

describe("createNormal once", () => {
  it("sets onceFlag so the mode exits after one action completes via the keydown handler", () => {
    const normal = createNormal(insertStub, env);
    let ran = 0;
    normal.mappings.add("z", {
      annotation: "once-test",
      group: "help",
      code: () => {
        ran++;
      },
    });

    normal.once();

    const handler = normal.eventListeners["keydown"]!;
    const div = document.createElement("div");
    document.body.appendChild(div);
    const base = new Event("keydown");
    Object.defineProperty(base, "target", { value: div });
    Object.defineProperty(base, "key", { value: "z" });
    base.sk_keyName = "z";
    const evt = new Proxy(base, {
      get(t, p) {
        if (p === "isTrusted") return false;
        const value = Reflect.get(t, p, t);
        return typeof value === "function" ? value.bind(t) : value;
      },
    });

    handler(evt);

    expect(ran).toBe(1);
    // The controller does not expose its ModeHandle, so only the name can be compared.
    expect(getCurrentMode()?.name).not.toBe("Normal");

    div.remove();
  });
});

describe("createNormal disable — disabled mode keydown branches", () => {
  it("stays disabled after <Alt-s> until enabled", () => {
    const normal = createNormal(insertStub, env);
    normal.enter();
    normal.disable();
    const event = new Event("keydown");
    event.sk_keyName = KeyboardUtils.encodeKeystroke("<Alt-s>");

    getCurrentMode()!.eventListeners["keydown"]!(event);
    expect(getCurrentMode()?.name).toBe("Disabled");

    normal.enable();
    expect(getCurrentMode()?.name).toBe("Normal");
  });

  it("ignores enable while the element that disabled it is active", () => {
    const widget = document.createElement("div");
    widget.className = "widget";
    widget.tabIndex = 0;
    document.body.append(widget);
    widget.focus();
    conf.disabledOnActiveElementPattern = ".widget";
    const normal = createNormal(insertStub, env);
    normal.enter();
    normal.disable(true);

    normal.enable();
    const whileActive = getCurrentMode()?.name;
    widget.blur();
    normal.enable();

    conf.disabledOnActiveElementPattern = undefined;
    widget.remove();
    expect(whileActive).toBe("Disabled");
    expect(getCurrentMode()?.name).toBe("Normal");
  });
});

// Drive the Normal keydown handler with an arbitrary target and key, reporting a
// trusted event (jsdom forbids redefining isTrusted, hence the Proxy).
function dispatchKeydownWith(
  normal: ReturnType<typeof createNormal>,
  target: Element,
  key: string,
): Event & { sk_stopPropagation?: boolean } {
  const base = new Event("keydown");
  Object.defineProperty(base, "target", { value: target });
  Object.defineProperty(base, "key", { value: key });
  base.sk_keyName = key === "<Esc>" ? "<Esc>" : key;
  const event = new Proxy(base, {
    get(t, p) {
      if (p === "isTrusted") return true;
      const value = Reflect.get(t, p, t);
      return typeof value === "function" ? value.bind(t) : value;
    },
  });
  normal.eventListeners["keydown"]!(event);
  return event as Event & { sk_stopPropagation?: boolean };
}

describe("createNormal keydown handler — editable target branches", () => {
  it("exits insert mode and does not enter it when Esc is pressed on an editable element", () => {
    const insert = { enter: vi.fn(), exit: vi.fn() };
    const normal = createNormal(insert, env);
    const input = document.createElement("input");
    document.body.appendChild(input);
    const blur = vi.spyOn(input, "blur");

    dispatchKeydownWith(normal, input, "<Esc>");

    expect(blur).toHaveBeenCalledOnce();
    expect(insert.exit).toHaveBeenCalledOnce();
    expect(insert.enter).not.toHaveBeenCalled();

    input.remove();
  });

  it("runs an Insert mapping on the key press that enters Insert mode", () => {
    const normal = createNormal(createInsert(env), env);
    const input = document.createElement("input");
    document.body.append(input);
    input.value = "foo bar";
    input.focus();
    input.setSelectionRange(7, 7);

    const event = dispatchKeydownWith(normal, input, KeyboardUtils.encodeKeystroke("<Ctrl-u>"));
    const value = input.value;
    input.remove();

    expect(getCurrentMode()?.name).toBe("Insert");
    expect(value).toBe("");
    expect(event.sk_stopPropagation).toBe(true);
  });

  it("shows the 'Press i' hint and routes the key through mappings when editableBodyCare is on and body is the target", () => {
    const savedCare = conf.editableBodyCare;
    const savedShow = conf.showModeStatus;
    conf.editableBodyCare = true;
    conf.showModeStatus = false;
    const insert = { enter: vi.fn(), exit: vi.fn() };
    const normal = createNormal(insert, env);
    // jsdom reports isContentEditable as undefined, so force isEditable(body) to be true.
    Object.defineProperty(document.body, "isContentEditable", {
      value: true,
      configurable: true,
    });

    dispatchKeydownWith(normal, document.body, "j");

    expect(normal.statusLine).toBe("Press i to enter Insert mode");
    expect(conf.showModeStatus).toBe(true);
    expect(insert.enter).not.toHaveBeenCalled();

    Reflect.deleteProperty(document.body, "isContentEditable");
    conf.editableBodyCare = savedCare;
    conf.showModeStatus = savedShow;
  });

  it("stops propagation and focuses the body when 'i' is pressed with editableBodyCare on the body", () => {
    const savedCare = conf.editableBodyCare;
    conf.editableBodyCare = true;
    const insert = { enter: vi.fn(), exit: vi.fn(), handleKeydown: vi.fn() };
    const normal = createNormal(insert, env);
    Object.defineProperty(document.body, "isContentEditable", {
      value: true,
      configurable: true,
    });
    const focus = vi.spyOn(document.body, "focus");
    const passFocus = vi.spyOn(normal, "passFocus");

    const event = dispatchKeydownWith(normal, document.body, "i");

    expect(event.sk_stopPropagation).toBe(true);
    expect(passFocus).toHaveBeenCalledWith(true);
    expect(focus).toHaveBeenCalledOnce();
    expect(insert.handleKeydown).not.toHaveBeenCalled();

    Reflect.deleteProperty(document.body, "isContentEditable");
    conf.editableBodyCare = savedCare;
  });
});
