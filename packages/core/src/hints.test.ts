import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { conf } from "./conf";
import type { EngineEnv } from "./engineEnv";
import { dispatchSKEvent } from "./events";
import createHints from "./hints";
import { getCurrentMode, initModeHub, ModeHandle, releaseBufferedKeyEvents } from "./mode";
import { initSKFunctionListener } from "./utils";

function makeInsert() {
  return { enter: vi.fn(), exit: vi.fn() };
}

function makeNormal() {
  return {
    isScrollKeyInHints: vi.fn().mockReturnValue(false),
    passFocus: vi.fn(),
    appendKeysForRepeat: vi.fn(),
    disable: vi.fn(),
  };
}

function makeClipboard() {
  return { write: vi.fn() };
}

describe("createHints — genLabels", () => {
  it("generates the correct number of labels", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    hints.setCharacters("asdf");
    expect(hints.genLabels(4)).toHaveLength(4);
    expect(hints.genLabels(8)).toHaveLength(8);
    expect(hints.genLabels(1)).toHaveLength(1);
  });

  it("produces single-character labels when total <= charset size", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    hints.setCharacters("asdf");
    const labels = hints.genLabels(4);
    expect(labels).toEqual(["A", "S", "D", "F"]);
  });

  it("produces two-character labels when total exceeds charset size", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    hints.setCharacters("asdf");
    const labels = hints.genLabels(16);
    expect(labels).toHaveLength(16);
    for (const label of labels) {
      expect(label.length).toBe(2);
    }
  });

  it("produces prefix-free labels (no label is a prefix of another)", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    hints.setCharacters("asdf");
    const labels = hints.genLabels(12);
    for (let i = 0; i < labels.length; i++) {
      for (let j = 0; j < labels.length; j++) {
        if (i !== j) {
          const li = labels[i]!;
          const lj = labels[j]!;
          expect(lj.startsWith(li)).toBe(false);
        }
      }
    }
  });

  it("produces unique labels", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    hints.setCharacters("asdf");
    const labels = hints.genLabels(14);
    const unique = new Set(labels);
    expect(unique.size).toBe(14);
  });

  it("labels use uppercase characters", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    hints.setCharacters("asdf");
    const labels = hints.genLabels(4);
    for (const label of labels) {
      expect(label).toBe(label.toUpperCase());
    }
  });

  it("returns exactly 0 labels when total is 0", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    hints.setCharacters("asdf");
    expect(hints.genLabels(0)).toHaveLength(0);
  });

  it("generates three-character labels for very large totals", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    hints.setCharacters("asdf");
    const labels = hints.genLabels(65);
    expect(labels).toHaveLength(65);
    const unique = new Set(labels);
    expect(unique.size).toBe(65);
    for (let i = 0; i < labels.length; i++) {
      for (let j = 0; j < labels.length; j++) {
        if (i !== j) {
          expect(labels[j]!.startsWith(labels[i]!)).toBe(false);
        }
      }
    }
  });

  it("respects a different character set", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    hints.setCharacters("jk");
    const labels = hints.genLabels(2);
    expect(labels).toEqual(["J", "K"]);
  });

  it("switches the charset to digits through the real create() path after setNumeric()", async () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    // create() is what swaps the charset, and it resolves without geometry
    // because the selector matches nothing in jsdom.
    expect(hints.getCharacters()).toBe("asdfgqwertzxcvb");
    hints.setNumeric();
    await hints.create("a.no-such-element", () => {});

    expect(hints.getCharacters()).toBe("1234567890");
    const labels = hints.genLabels(10);
    for (const label of labels) {
      expect(/^[0-9]$/.test(label)).toBe(true);
    }
  });
});

// A character set is usable as long as its characters stay distinct once uppercased, so the pool
// draws unique characters and then raises an arbitrary subset of them.
const hintCharset = fc
  .uniqueArray(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789"), {
    minLength: 2,
    maxLength: 10,
  })
  .chain((chars) =>
    fc
      .array(fc.boolean(), { minLength: chars.length, maxLength: chars.length })
      .map((raised) => chars.map((c, at) => (raised[at] ? c.toUpperCase() : c)).join("")),
  );

const hintTotal = fc.nat({ max: 200 });

describe("createHints — genLabels properties", () => {
  // The harness is shared across runs because genLabels only reads the character
  // set that setCharacters assigns, so no state survives one run into the next.
  it("returns exactly as many labels as requested", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    fc.assert(
      fc.property(hintCharset, hintTotal, (charset, total) => {
        hints.setCharacters(charset);
        expect(hints.genLabels(total)).toHaveLength(total);
      }),
    );
  });

  it("never repeats a label", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    fc.assert(
      fc.property(hintCharset, hintTotal, (charset, total) => {
        hints.setCharacters(charset);
        const labels = hints.genLabels(total);
        expect(new Set(labels).size).toBe(labels.length);
      }),
    );
  });

  it("never makes a label that is a proper prefix of another label", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    fc.assert(
      fc.property(hintCharset, hintTotal, (charset, total) => {
        hints.setCharacters(charset);
        // A proper prefix sorts immediately before every string it prefixes, so
        // adjacent pairs of the sorted labels cover all prefix relations.
        let previous: string | undefined;
        for (const label of hints.genLabels(total).toSorted()) {
          if (previous != null) {
            expect(label.startsWith(previous)).toBe(false);
          }
          previous = label;
        }
      }),
    );
  });

  it("draws every label from the uppercased character set and leaves none empty", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    fc.assert(
      fc.property(hintCharset, hintTotal, (charset, total) => {
        hints.setCharacters(charset);
        const upper = charset.toUpperCase();
        for (const label of hints.genLabels(total)) {
          expect(label.length).toBeGreaterThan(0);
          for (const ch of label) {
            expect(upper.includes(ch)).toBe(true);
          }
        }
      }),
    );
  });
});

describe("createHints — getCharacters / setCharacters", () => {
  it("returns the default character set", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    expect(hints.getCharacters()).toBe("asdfgqwertzxcvb");
  });

  it("returns the updated character set after setCharacters", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    hints.setCharacters("jkl");
    expect(hints.getCharacters()).toBe("jkl");
  });

  it.each(["", "a", "aA", "Aa", "abcA", "ß", "aß"])(
    "rejects %o, which cannot label more than one hint apiece",
    (chars) => {
      const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
      expect(() => hints.setCharacters(chars)).toThrow(RangeError);
    },
  );

  it("keeps the previous character set after a rejected one", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    hints.setCharacters("jkl");
    expect(() => hints.setCharacters("a")).toThrow(RangeError);
    expect(hints.getCharacters()).toBe("jkl");
  });

  it("accepts a mixed-case set whose characters stay distinct once uppercased", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    hints.setCharacters("aB");
    expect(hints.getCharacters()).toBe("aB");
  });
});

describe("createHints — setCharacters over arbitrary strings", () => {
  // Every string a user config can pass goes through here, and a set genLabels cannot work with
  // has to be turned away before it is stored, because genLabels grows its labels in a loop that
  // no vitest timeout can interrupt.
  it("either rejects a character set or generates that many distinct labels from it", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    fc.assert(
      fc.property(fc.string({ maxLength: 8 }), hintTotal, (charset, total) => {
        try {
          hints.setCharacters(charset);
        } catch (error) {
          expect(error).toBeInstanceOf(RangeError);
          return;
        }
        const labels = hints.genLabels(total);
        expect(labels).toHaveLength(total);
        expect(new Set(labels).size).toBe(total);
      }),
    );
  });
});

describe("createHints — getSelector()", () => {
  it("returns an empty string before any create() call", () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    expect(hints.getSelector()).toBe("");
  });
});

function makeEngineEnv(): EngineEnv {
  return {
    notify: () => {},
    isInUIFrame: () => false,
    reportIssue: vi.fn(),
    tabOpenLink: () => {},
    getExtensionURL: (path: string) => path,
    log: () => {},
    surfingkeys: undefined,
  };
}

// jsdom lays nothing out, so the target carries the geometry filterInvisibleElements reads.
function makeHintTarget(tag = "a"): HTMLElement {
  const element = document.createElement(tag);
  document.body.append(element);
  Object.defineProperty(element, "offsetWidth", { value: 50, configurable: true });
  Object.defineProperty(element, "offsetHeight", { value: 20, configurable: true });
  element.getBoundingClientRect = () => new DOMRect(10, 10, 50, 20);
  return element;
}

type KeyPress = Event & {
  sk_keyName?: string;
  sk_stopPropagation?: boolean;
  keyCode?: number;
  shiftKey?: boolean;
};

function pressKey(
  key: string,
  init: { keyCode?: number; shiftKey?: boolean } = {},
  target: EventTarget = window,
): KeyPress {
  const event: KeyPress = new Event("keydown", { bubbles: true, cancelable: true });
  Object.assign(event, init, { sk_keyName: key });
  target.dispatchEvent(event);
  return event;
}

// Passing the init through unchanged would throw, as jsdom rejects its own window as the view.
function stubMouseEventView(): void {
  const NativeMouseEvent = MouseEvent;
  vi.stubGlobal(
    "MouseEvent",
    class extends NativeMouseEvent {
      constructor(type: string, { view: _view, ...init }: MouseEventInit) {
        super(type, init);
      }
    },
  );
}

describe("createHints — mouse events on the picked element", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    stubMouseEventView();
    initModeHub(makeEngineEnv());
    releaseBufferedKeyEvents();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("dispatches only the requested mouse events on the picked element", async () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    const target = makeHintTarget();
    const fired: string[] = [];
    for (const name of ["mouseover", "mousedown", "click"]) {
      target.addEventListener(name, () => fired.push(name));
    }

    await hints.create([target, makeHintTarget()], hints.dispatchMouseClick, {
      mouseEvents: ["mouseover"],
    });
    hints.feedkeys("a");
    await vi.runAllTimersAsync();

    expect(fired).toEqual(["mouseover"]);
  });

  it("clicks only the drawn elements among those a snippet marked", async () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    const undrawn = document.createElement("button");
    document.body.append(undrawn);
    const scrolledOut = makeHintTarget();
    scrolledOut.getBoundingClientRect = () => new DOMRect(10, -500, 50, 20);
    const hidden = makeHintTarget();
    hidden.style.visibility = "hidden";
    const inHiddenDialog = makeHintTarget();
    const inClosedDialog = makeHintTarget();
    const revealedOnHover = makeHintTarget();
    for (const [target, style] of [
      [inHiddenDialog, "visibility: hidden"],
      [inClosedDialog, "opacity: 0; pointer-events: none"],
      [revealedOnHover, "opacity: 0"],
    ] as const) {
      const wrapper = document.createElement("div");
      wrapper.style.cssText = style;
      document.body.append(wrapper);
      wrapper.append(target);
    }
    const styledCheckbox = document.createElement("input");
    styledCheckbox.type = "checkbox";
    styledCheckbox.style.opacity = "0";
    styledCheckbox.getBoundingClientRect = scrolledOut.getBoundingClientRect;
    document.body.append(styledCheckbox);
    const clicked: string[] = [];
    const targets = {
      undrawn,
      hidden,
      inHiddenDialog,
      inClosedDialog,
      revealedOnHover,
      styledCheckbox,
      scrolledOut,
      drawn: makeHintTarget(),
    };
    for (const [name, target] of Object.entries(targets)) {
      target.classList.add("surfingkeys--hints--clicking");
      target.addEventListener("click", () => clicked.push(name));
    }

    hints.click(".surfingkeys--hints--clicking", true);
    await vi.runAllTimersAsync();

    expect(clicked).toEqual(["scrolledOut", "revealedOnHover", "styledCheckbox", "drawn"]);
    expect(document.querySelectorAll(".surfingkeys--hints--clicking")).toHaveLength(0);
  });

  it("holds Shift only for the capital label it was typed with", async () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    const targets = [makeHintTarget(), makeHintTarget()];
    const shiftKeys: boolean[] = [];
    for (const target of targets) {
      target.addEventListener("click", (event) => shiftKeys.push(event.shiftKey));
    }

    await hints.create(targets, hints.dispatchMouseClick, { multipleHits: true });
    pressKey("A");
    pressKey("s");
    pressKey("<Esc>");
    await vi.runAllTimersAsync();

    expect(shiftKeys).toEqual([true, false]);
  });

  function shownHints(): Element | null {
    return document.querySelector(".surfingkeys_hints_host");
  }

  function makeInputTarget(): HTMLInputElement {
    const input = document.createElement("input");
    document.body.append(input);
    Object.defineProperty(input, "offsetWidth", { value: 50, configurable: true });
    Object.defineProperty(input, "offsetHeight", { value: 20, configurable: true });
    input.getBoundingClientRect = () => new DOMRect(10, 10, 50, 20);
    return input;
  }

  it("takes the hints down once an input is picked among multiple hits", async () => {
    const insert = makeInsert();
    const hints = createHints(insert, makeNormal(), makeClipboard());
    const input = makeInputTarget();

    await hints.create([input, makeHintTarget()], hints.dispatchMouseClick, {
      multipleHits: true,
    });
    pressKey("a");
    await vi.runAllTimersAsync();

    expect(insert.enter).toHaveBeenCalledExactlyOnceWith(input);
    expect(shownHints()).toBeNull();
  });

  it("takes the only hint of multiple hits down after picking it", async () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    const picked = vi.fn();

    await hints.create([makeHintTarget()], picked, { multipleHits: true });

    expect(picked).toHaveBeenCalledOnce();
    expect(shownHints()).toBeNull();
  });

  it("keeps the hints up after a link is picked among multiple hits", async () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());

    await hints.create([makeHintTarget(), makeHintTarget()], hints.dispatchMouseClick, {
      multipleHits: true,
    });
    pressKey("a");
    await vi.runAllTimersAsync();

    expect(shownHints()).not.toBeNull();
    pressKey("<Esc>");
    expect(shownHints()).toBeNull();
  });

  function pressBackspace(): void {
    window.dispatchEvent(Object.assign(new Event("keydown"), { keyCode: 8 }));
  }

  function scrollPage(): void {
    dispatchSKEvent("hints", ["scrollStarted"]);
    dispatchSKEvent("hints", ["scrollDone"]);
  }

  async function clickWithLabel(type: (hints: ReturnType<typeof createHints>) => void) {
    const normal = makeNormal();
    normal.isScrollKeyInHints.mockImplementation((key: string) => key === "G");
    const hints = createHints(makeInsert(), normal, makeClipboard());
    hints.setCharacters("as");
    const clicks: { shiftKey: boolean; ctrlKey: boolean }[] = [];
    const targets = Array.from({ length: 5 }, () => makeHintTarget());
    for (const target of targets) {
      target.addEventListener("click", ({ shiftKey, ctrlKey }) =>
        clicks.push({ shiftKey, ctrlKey }),
      );
    }

    await hints.create(targets, hints.dispatchMouseClick);
    type(hints);
    await vi.runAllTimersAsync();

    return clicks;
  }

  it.each([
    { typed: "a capital first character", keys: ["A", "s"] },
    { typed: "a capital last character", keys: ["a", "S"] },
  ])("holds Shift for a label with $typed", async ({ keys }) => {
    const clicks = await clickWithLabel(() => keys.forEach((key) => pressKey(key)));

    expect(clicks).toEqual([{ shiftKey: true, ctrlKey: false }]);
  });

  it("holds Shift for a capital that Backspace left in the label", async () => {
    const clicks = await clickWithLabel(() => {
      pressKey("A");
      pressKey("a");
      pressBackspace();
      pressKey("s");
    });

    expect(clicks).toEqual([{ shiftKey: true, ctrlKey: false }]);
  });

  it("holds no Shift for a capital that Backspace erased", async () => {
    const clicks = await clickWithLabel(() => {
      pressKey("A");
      pressBackspace();
      pressKey("s");
      pressKey("a");
    });

    expect(clicks).toEqual([{ shiftKey: false, ctrlKey: false }]);
  });

  it("holds no Shift for a capital that scrolling cleared", async () => {
    const clicks = await clickWithLabel(() => {
      pressKey("A");
      scrollPage();
      pressKey("s");
      pressKey("a");
    });

    expect(clicks).toEqual([{ shiftKey: false, ctrlKey: false }]);
  });

  it("holds no Shift for a capital scroll key", async () => {
    const clicks = await clickWithLabel(() => {
      pressKey("G");
      scrollPage();
      pressKey("s");
      pressKey("a");
    });

    expect(clicks).toEqual([{ shiftKey: false, ctrlKey: false }]);
  });

  it("holds no Shift for a label that is fed rather than typed", async () => {
    const clicks = await clickWithLabel((hints) => hints.feedkeys("AS"));

    expect(clicks).toEqual([{ shiftKey: false, ctrlKey: false }]);
  });

  it("opens a new tab for a capital label when hintShiftNonActive is set", async () => {
    const { hintShiftNonActive } = conf;
    onTestFinished(() => {
      conf.hintShiftNonActive = hintShiftNonActive;
    });
    conf.hintShiftNonActive = true;

    const clicks = await clickWithLabel(() => ["S", "a"].forEach((key) => pressKey(key)));

    expect(clicks).toEqual([{ shiftKey: false, ctrlKey: true }]);
  });
});

// A double that entered no mode would hide a hints teardown that takes insert mode down with it.
function makeModalInsert() {
  const mode = new ModeHandle("Insert");
  return { enter: vi.fn((_element: HTMLElement) => void mode.enter()), exit: vi.fn() };
}

function hintHosts(): NodeListOf<Element> {
  return document.querySelectorAll(".surfingkeys_hints_host");
}

function leaveHintsPage(): void {
  for (let mode = getCurrentMode(); mode != null; mode = getCurrentMode()) {
    mode.exit();
  }
  hintHosts().forEach((host) => host.remove());
  document.body.replaceChildren();
}

// toEqual would accept any other element with the same markup, so elements are compared by index.
function indicesIn(targets: Element[], elements: (EventTarget | null)[]): number[] {
  return elements.map((element) => targets.findIndex((target) => target === element));
}

type Click = { target: EventTarget | null; modifiers: boolean[] };

function recordClicks(): Click[] {
  const clicks: Click[] = [];
  document.body.addEventListener("click", record);
  onTestFinished(() => document.body.removeEventListener("click", record));
  function record(event: MouseEvent): void {
    event.preventDefault();
    clicks.push({
      target: event.target,
      modifiers: [event.ctrlKey, event.metaKey, event.shiftKey],
    });
  }
  return clicks;
}

describe("createHints — picking a target by its label", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    stubMouseEventView();
    initModeHub(makeEngineEnv());
    releaseBufferedKeyEvents();
  });

  afterEach(() => {
    leaveHintsPage();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function makeLabelledHints(insert = makeInsert()) {
    const hints = createHints(insert, makeNormal(), makeClipboard());
    hints.setCharacters("asdf");
    return hints;
  }

  function makeTargets(count: number): HTMLElement[] {
    return Array.from({ length: count }, () => makeHintTarget());
  }

  it("takes the hints down at once and clicks only the labelled link after the flash", async () => {
    const hints = makeLabelledHints();
    const targets = makeTargets(2);
    const clicks = recordClicks();
    await hints.create(targets, hints.dispatchMouseClick);

    pressKey("s");
    expect(hintHosts()).toHaveLength(0);
    expect(getCurrentMode()).toBeUndefined();
    expect(clicks).toEqual([]);

    await vi.advanceTimersByTimeAsync(100);
    expect(
      indicesIn(
        targets,
        clicks.map(({ target }) => target),
      ),
    ).toEqual([1]);
  });

  it.each([
    { platform: "Linux x86_64", key: "s", attrs: {}, held: [false, false, false] },
    { platform: "Linux x86_64", key: "S", attrs: {}, held: [false, false, true] },
    {
      platform: "Linux x86_64",
      key: "s",
      attrs: { tabbed: true, active: false },
      held: [true, false, false],
    },
    {
      platform: "Linux x86_64",
      key: "s",
      attrs: { tabbed: true, active: true },
      held: [true, false, true],
    },
    {
      platform: "MacIntel",
      key: "s",
      attrs: { tabbed: true, active: false },
      held: [false, true, false],
    },
    {
      platform: "MacIntel",
      key: "s",
      attrs: { tabbed: true, active: true },
      held: [false, true, true],
    },
  ])(
    "clicks with [ctrl, meta, shift] = $held for $key with $attrs on $platform",
    async ({ platform, key, attrs, held }) => {
      vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
      const hints = makeLabelledHints();
      const clicks = recordClicks();
      await hints.create(makeTargets(2), hints.dispatchMouseClick, attrs);

      pressKey(key);
      await vi.advanceTimersByTimeAsync(100);

      expect(clicks.map(({ modifiers }) => modifiers)).toEqual([held]);
    },
  );

  it("forgets the shift of a capital label once the hints are gone", async () => {
    const hints = makeLabelledHints();
    const targets = makeTargets(2);
    const clicks = recordClicks();

    for (const key of ["S", "s"]) {
      await hints.create(targets, hints.dispatchMouseClick);
      pressKey(key);
      await vi.advanceTimersByTimeAsync(100);
    }

    expect(clicks.map(({ modifiers }) => modifiers)).toEqual([
      [false, false, true],
      [false, false, false],
    ]);
  });

  it("focuses a labelled input and leaves it in insert mode", async () => {
    const insert = makeModalInsert();
    const hints = makeLabelledHints(insert);
    const input = makeHintTarget("input");
    await hints.create([makeHintTarget(), input], hints.dispatchMouseClick);

    pressKey("s");

    expect(document.activeElement).toBe(input);
    expect(insert.enter).toHaveBeenCalledExactlyOnceWith(input);
    expect(getCurrentMode()?.name).toBe("Insert");
  });

  it("stays in hints mode to pick one target after another with multipleHits", async () => {
    const hints = makeLabelledHints();
    const targets = makeTargets(3);
    const picked: Element[] = [];
    await hints.create(targets, (element: Element) => picked.push(element), {
      multipleHits: true,
    });

    pressKey("a");
    pressKey("s");

    expect(indicesIn(targets, picked)).toEqual([0, 1]);
    expect(getCurrentMode()?.name).toBe("Hints");
  });

  it.each([
    { typed: "a then s", keys: [["a"], ["s"]], index: 4 },
    { typed: "a, Backspace, then s", keys: [["a"], ["", 8], ["s"]], index: 0 },
  ] as const)("picks target $index of five by typing $typed", async ({ keys, index }) => {
    const hints = makeLabelledHints();
    const targets = makeTargets(5);
    const picked: Element[] = [];
    await hints.create(targets, (element: Element) => picked.push(element));

    for (const [key, keyCode] of keys) {
      expect(picked).toEqual([]);
      pressKey(key, keyCode == null ? {} : { keyCode });
    }

    expect(indicesIn(targets, picked)).toEqual([index]);
    expect(getCurrentMode()).toBeUndefined();
  });

  it("picks the only target without a key press", async () => {
    const hints = makeLabelledHints();
    const target = makeHintTarget();
    const picked: Element[] = [];

    await hints.create([target], (element: Element) => picked.push(element));

    expect(indicesIn([target], picked)).toEqual([0]);
    expect(getCurrentMode()).toBeUndefined();
  });

  it("narrows numeric hints by the typed text until one target is left", async () => {
    const hints = makeLabelledHints();
    hints.setNumeric();
    const targets = ["alpha", "beta", "bravo"].map((innerText) =>
      Object.assign(makeHintTarget(), { innerText }),
    );
    const picked: Element[] = [];
    await hints.create(targets, (element: Element) => picked.push(element));

    pressKey("b");
    expect(picked).toEqual([]);

    pressKey("e");
    expect(indicesIn(targets, picked)).toEqual([1]);
    expect(getCurrentMode()).toBeUndefined();
  });
});

describe("createHints — createInputLayer()", () => {
  beforeEach(() => {
    initModeHub(makeEngineEnv());
    releaseBufferedKeyEvents();
  });

  afterEach(leaveHintsPage);

  function showInputLayer(count: number) {
    const insert = makeModalInsert();
    const inputs = Array.from({ length: count }, () => makeHintTarget("input"));
    createHints(insert, makeNormal(), makeClipboard()).createInputLayer();
    return { insert, inputs };
  }

  it("cycles the focus through the inputs with Tab and Shift-Tab", () => {
    const { insert, inputs } = showInputLayer(3);
    const focused = [document.activeElement];

    for (const shiftKey of [false, false, false, true]) {
      const event = pressKey("<Tab>", { keyCode: 9, shiftKey }, document.activeElement ?? window);
      expect(event.defaultPrevented).toBe(true);
      focused.push(document.activeElement);
    }

    expect(indicesIn(inputs, focused)).toEqual([0, 1, 2, 0, 2]);
    expect(insert.enter).not.toHaveBeenCalled();
  });

  it("enters insert mode on a typed character and lets the focused input receive it", () => {
    const { insert, inputs } = showInputLayer(2);
    pressKey("<Tab>", { keyCode: 9 });
    const received = vi.fn();
    inputs[1]?.addEventListener("keydown", received);

    const event = pressKey("x", { keyCode: 88 }, document.activeElement ?? window);

    expect(received).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(false);
    expect(
      indicesIn(
        inputs,
        insert.enter.mock.calls.map(([element]) => element),
      ),
    ).toEqual([1]);
    expect(getCurrentMode()?.name).toBe("Insert");
    expect(hintHosts()).toHaveLength(0);
  });

  it("goes straight to insert mode in the only input", () => {
    const { insert, inputs } = showInputLayer(1);

    expect(document.activeElement).toBe(inputs[0]);
    expect(insert.enter).toHaveBeenCalledExactlyOnceWith(inputs[0]);
    expect(getCurrentMode()?.name).toBe("Insert");
  });
});

describe("createHints — previousPage() and nextPage()", () => {
  const { pageUrlRegex } = conf;
  const { href } = window.location;

  beforeEach(() => {
    vi.useFakeTimers();
    stubMouseEventView();
    initModeHub(makeEngineEnv());
    releaseBufferedKeyEvents();
    // jsdom has no hit testing, and a null hit leaves every link counted as uncovered.
    Object.defineProperty(document, "elementFromPoint", { value: () => null, configurable: true });
    history.replaceState(null, "", "#p5");
  });

  afterEach(() => {
    leaveHintsPage();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(document, "elementFromPoint");
    history.replaceState(null, "", href);
    conf.pageUrlRegex = pageUrlRegex;
  });

  function makePageLink(text: string): HTMLElement {
    const link = makeHintTarget();
    link.textContent = text;
    link.setAttribute("href", `/${text}`);
    link.style.cursor = "pointer";
    return link;
  }

  it.each([
    { direction: "previousPage", index: 0 },
    { direction: "nextPage", index: 2 },
  ] as const)("$direction() clicks the link that names it", async ({ direction, index }) => {
    conf.pageUrlRegex = [/(.*#p)(\d+)(.*)/];
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    const links = ["previous", "archive", "next"].map(makePageLink);
    const clicks = recordClicks();

    expect(hints[direction]()).toBe(true);
    await vi.advanceTimersByTimeAsync(100);

    expect(
      indicesIn(
        links,
        clicks.map(({ target }) => target),
      ),
    ).toEqual([index]);
    expect(window.location.hash).toBe("#p5");
  });

  it("counts the page number in the URL when no link matches", () => {
    conf.pageUrlRegex = [/(.*#p)(\d+)(.*)/];
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());

    expect(hints.nextPage()).toBe(true);
    expect(window.location.hash).toBe("#p6");

    expect(hints.previousPage()).toBe(true);
    expect(window.location.hash).toBe("#p5");
  });

  it.each(["previousPage", "nextPage"] as const)(
    "%s() reports failure and stays put without a link or a URL pattern",
    (direction) => {
      conf.pageUrlRegex = [];
      const hints = createHints(makeInsert(), makeNormal(), makeClipboard());

      expect(hints[direction]()).toBe(false);
      expect(window.location.hash).toBe("#p5");
    },
  );
});

describe("createHints — events targeting an element in an open shadow root", () => {
  beforeEach(() => {
    initModeHub(makeEngineEnv());
    releaseBufferedKeyEvents();
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  function makeShadowTarget(): HTMLElement {
    const host = document.createElement("div");
    document.body.append(host);
    const target = makeHintTarget();
    host.attachShadow({ mode: "open" }).append(target);
    return target;
  }

  function listenAsSnippet(handlers: Parameters<typeof initSKFunctionListener>[1]): void {
    const add = vi.spyOn(document, "addEventListener");
    initSKFunctionListener("user", handlers, true);
    const registrations = add.mock.calls.slice();
    add.mockRestore();
    onTestFinished(() => {
      for (const registration of registrations) {
        document.removeEventListener(...registration);
      }
    });
  }

  it("reports the picked element to a snippet callback", async () => {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    const target = makeShadowTarget();
    const onHintClicked = vi.fn();
    listenAsSnippet({ onHintClicked });

    await hints.create([target, makeHintTarget()], null);
    hints.feedkeys("a");
    await vi.waitFor(() => expect(getCurrentMode()).toBeUndefined());

    expect(onHintClicked).toHaveBeenCalledWith(false, target);
  });

  it("focuses the editable element a snippet dispatches a mouse click on", () => {
    createHints(makeInsert(), makeNormal(), makeClipboard());
    const input = document.createElement("input");
    makeShadowTarget().replaceWith(input);

    dispatchSKEvent("hints", ["dispatchMouseClick"], input);

    expect(input.matches(":focus")).toBe(true);
  });
});

describe("createHints — click() on the elements a snippet marked", () => {
  beforeEach(() => {
    initModeHub(makeEngineEnv());
    releaseBufferedKeyEvents();
  });

  afterEach(() => {
    pressKey("<Esc>");
    document.body.replaceChildren();
  });

  function clickMarkedTargets(cursor: string): void {
    const hints = createHints(makeInsert(), makeNormal(), makeClipboard());
    for (const target of [makeHintTarget(), makeHintTarget()]) {
      target.style.cursor = cursor;
      target.classList.add("surfingkeys--hints--clicking");
    }
    hints.click(".surfingkeys--hints--clicking");
  }

  it.each(["pointer", "default"])("shows hints for them when their cursor is %s", (cursor) => {
    clickMarkedTargets(cursor);

    expect(getCurrentMode()?.name).toBe("Hints");
  });

  it("leaves no mark for the next call to pick up", () => {
    clickMarkedTargets("pointer");

    expect(document.querySelectorAll(".surfingkeys--hints--clicking")).toHaveLength(0);
  });
});

describe("createHints — scroll keys while hints are shown", () => {
  // The mode hub's stack and listeners are module-level, so they carry over between tests.
  beforeEach(() => {
    initModeHub(makeEngineEnv());
    releaseBufferedKeyEvents();
  });

  // Only the Esc teardown detaches the host; exiting the mode leaves it on the document.
  afterEach(() => {
    pressKey("<Esc>");
    document.body.replaceChildren();
  });

  function makeScrollingNormal() {
    const normal = makeNormal();
    normal.isScrollKeyInHints.mockImplementation((key: string) => key === "j");
    return normal;
  }

  async function showHints(hints: ReturnType<typeof createHints>): Promise<void> {
    const found = await hints.create([makeHintTarget(), makeHintTarget()], () => {});
    expect(found).toBe(2);
    expect(getCurrentMode()?.name).toBe("Hints");
  }

  it("takes the hints off the document and leaves hints mode on Esc", async () => {
    const hints = createHints(makeInsert(), makeScrollingNormal(), makeClipboard());
    hints.setCharacters("asdf");
    await showHints(hints);
    expect(hintHosts()).toHaveLength(1);

    pressKey("<Esc>");

    expect(hintHosts()).toHaveLength(0);
    expect(getCurrentMode()).toBeUndefined();
  });

  it("hands a scroll key outside the character set to normal mode", async () => {
    const hints = createHints(makeInsert(), makeScrollingNormal(), makeClipboard());
    hints.setCharacters("asdf");
    await showHints(hints);

    expect(pressKey("j").sk_stopPropagation).toBe(false);
  });

  it("hands a scroll key on to normal mode once it leaves the character set", async () => {
    const hints = createHints(makeInsert(), makeScrollingNormal(), makeClipboard());
    hints.setCharacters("jkl");
    hints.setCharacters("asdf");
    await showHints(hints);

    expect(pressKey("j").sk_stopPropagation).toBe(false);
  });

  it("keeps a scroll key that is a hint character from scrolling the page", async () => {
    const hints = createHints(makeInsert(), makeScrollingNormal(), makeClipboard());
    hints.setCharacters("jkl");
    await showHints(hints);

    expect(pressKey("j").sk_stopPropagation).toBe(true);
  });

  it("hands a scroll key on to normal mode once scrolling leaves no target in view", async () => {
    const hints = createHints(makeInsert(), makeScrollingNormal(), makeClipboard());
    await showHints(hints);

    document.dispatchEvent(new CustomEvent("surfingkeys:hints", { detail: ["scrollStarted"] }));
    for (const target of document.querySelectorAll("a")) {
      target.getBoundingClientRect = () => new DOMRect(10, -500, 50, 20);
    }
    document.dispatchEvent(new CustomEvent("surfingkeys:hints", { detail: ["scrollDone"] }));
    expect(getCurrentMode()?.name).toBe("Hints");

    expect(pressKey("j").sk_stopPropagation).toBe(false);
  });
});
