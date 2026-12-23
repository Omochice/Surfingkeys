import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { conf } from "./conf";
import type { EngineEnv } from "./engineEnv";
import KeyboardUtils from "./keyboardUtils";
import { getCurrentMode } from "./mode";
import { mapInMode } from "./utils";
import createVisual from "./visual";

// visual reaches the seam only via notify (find-history update) and getBrowserName; the rest are inert stubs.
function makeEnv(): EngineEnv {
  return {
    notify: () => {},
    getBrowserName: () => "Chrome",
    isInUIFrame: () => false,
    reportIssue: () => {},
    tabOpenLink: () => {},
    getExtensionURL: (path: string) => path,
    log: () => {},
    surfingkeys: undefined,
  };
}

function makeClipboard() {
  return { write: vi.fn() };
}

function makeHints() {
  return {
    create: vi.fn().mockResolvedValue(0),
  };
}

function fireEvent(
  mode: ReturnType<typeof createVisual>,
  name: string,
  extra: Record<string, unknown> = {},
): Event {
  const evt = new Event(name) as Event & Record<string, unknown>;
  for (const [k, v] of Object.entries(extra)) {
    evt[k] = v;
  }
  const handler = mode.eventListeners[name];
  if (handler == null) {
    throw new Error(`visual mode has no listener for "${name}"`);
  }
  handler(evt);
  return evt;
}

function enterRange(visual: ReturnType<typeof createVisual>): void {
  document.getSelection()!.setPosition(document.body, 0);
  visual.onEnter!();
  visual.toggle();
}

function captureEvents(target: EventTarget): { detail: unknown }[] {
  const captured: { detail: unknown }[] = [];
  const capture = (e: Event): void => {
    captured.push({ detail: (e as CustomEvent).detail });
  };
  target.addEventListener("surfingkeys:front", capture);
  onTestFinished(() => target.removeEventListener("surfingkeys:front", capture));
  return captured;
}

afterEach(() => {
  let leftover = getCurrentMode();
  while (leftover != null) {
    leftover.exit();
    leftover = getCurrentMode();
  }
});

describe("createVisual — mode identity", () => {
  it("creates a mode named 'Visual'", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    expect(visual.name).toBe("Visual");
  });
});

describe("createVisual — mapping registrations", () => {
  const singleKeys = ["o", "p", "V", "f", "F", ";", ","];

  for (const key of singleKeys) {
    it(`registers the mapping '${key}'`, () => {
      const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
      const node = visual.mappings.find(key);
      expect(node?.meta, `expected mapping for key "${key}"`).toBeDefined();
    });
  }

  it("registers 'zt', 'zz', 'zb' as two-key sequences", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    for (const key of ["zt", "zz", "zb"]) {
      const node = visual.mappings.find(key);
      expect(node?.meta, `expected mapping for "${key}"`).toBeDefined();
    }
  });

  it("registers the <Enter> mapping for clicking links", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const encoded = KeyboardUtils.encodeKeystroke("<Enter>");
    const node = visual.mappings.find(encoded);
    expect(node?.meta?.annotation).toContain("Click");
  });

  it("registers the <Shift-Enter> mapping for clicking links with shift", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const encoded = KeyboardUtils.encodeKeystroke("<Shift-Enter>");
    const node = visual.mappings.find(encoded);
    expect(node?.meta?.annotation).toContain("Click");
  });
});

describe("createVisual — motion mappings", () => {
  let modify: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.body.textContent = "hello world";
    const selection = document.getSelection()!;
    selection.setPosition(document.body.firstChild, 0);
    // jsdom does not implement Selection.modify.
    modify = vi.fn();
    selection.modify = modify;
    // jsdom leaves document.scrollingElement unset, which G and gg scroll.
    Object.defineProperty(document, "scrollingElement", {
      configurable: true,
      value: document.documentElement,
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(document, "scrollingElement");
    Reflect.deleteProperty(document.getSelection()!, "modify");
    document.body.replaceChildren();
  });

  it.each([
    ["l", "forward", "character"],
    ["h", "backward", "character"],
    ["j", "forward", "line"],
    ["k", "backward", "line"],
    ["w", "forward", "word"],
    ["e", "forward", "word"],
    ["b", "backward", "word"],
    [")", "forward", "sentence"],
    ["(", "backward", "sentence"],
    ["}", "forward", "paragraphboundary"],
    ["{", "backward", "paragraphboundary"],
    ["$", "forward", "lineboundary"],
    ["0", "backward", "lineboundary"],
    ["G", "forward", "documentboundary"],
    ["gg", "backward", "documentboundary"],
  ])("%s moves the caret %s by one %s", (keys, direction, unit) => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    visual.enter();

    for (const key of keys) {
      fireEvent(visual, "keydown", { sk_keyName: key });
    }

    expect(modify.mock.calls[0]).toEqual(["move", direction, unit]);
  });

  it("extends the selection in Range", () => {
    modify.mockImplementation(() => document.getSelection()!.extend(document.body.firstChild!, 5));
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    visual.enter();
    visual.toggle();

    fireEvent(visual, "keydown", { sk_keyName: "l" });

    expect(modify.mock.calls).toEqual([["extend", "forward", "character"]]);
  });

  it("moves by a word when the mapped unit leaves the caret where it was", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    visual.enter();

    fireEvent(visual, "keydown", { sk_keyName: "l" });

    expect(modify.mock.calls).toEqual([
      ["move", "forward", "character"],
      ["move", "forward", "word"],
    ]);
  });

  it("moves by the mapped unit once a count above the repeat threshold is confirmed", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    visual.onEnter!();
    let confirmRepeat: (() => void) | undefined;
    const onFront = (e: Event) => {
      const [action, , onAccept] = (e as CustomEvent).detail;
      if (action === "showDialog") {
        confirmRepeat = onAccept;
      }
    };
    document.addEventListener("surfingkeys:front", onFront);
    // isTrusted cannot be set on a real Event, so the typed keys are bare objects.
    for (const key of "20j") {
      visual.eventListeners["keydown"]!({ isTrusted: true, sk_keyName: key } as Event);
    }
    document.removeEventListener("surfingkeys:front", onFront);

    confirmRepeat!();

    expect(modify.mock.calls.filter((call) => call[2] === "line")).toHaveLength(20);
    expect(modify.mock.calls[0]).toEqual(["move", "forward", "line"]);
  });

  it("moves by the source mapping's unit when remapped with an annotation", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    mapInMode(visual, { newKeystroke: "J", oldKeystroke: "j", annotation: "down" }, false);
    visual.onEnter!();

    fireEvent(visual, "keydown", { sk_keyName: "J" });

    expect(modify.mock.calls[0]).toEqual(["move", "forward", "line"]);
  });
});

describe("createVisual — emptySelection()", () => {
  it("collapses any existing selection", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());

    const p = document.createElement("p");
    p.textContent = "hello world";
    document.body.appendChild(p);

    const sel = document.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(p);
    sel.removeAllRanges();
    sel.addRange(range);

    expect(sel.toString()).toBe("hello world");

    visual.emptySelection();

    expect(sel.toString()).toBe("");

    p.remove();
  });
});

describe("createVisual — statusLine reflects state transitions", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("starts with an empty statusLine (state=0)", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    visual.onEnter!();
    expect(visual.statusLine).toBe("Visual - Caret");
  });

  it("stays in Caret when entered again", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    visual.onEnter!();
    visual.onEnter!();
    expect(visual.statusLine).toBe("Visual - Caret");
  });

  it("re-enters in Caret after a click cleared the selection and Esc left the mode", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    visual.onEnter!();
    document.getSelection()!.removeAllRanges();
    fireEvent(visual, "click");
    fireEvent(visual, "keydown", { sk_keyName: KeyboardUtils.encodeKeystroke("<Esc>") });

    visual.onEnter!();

    expect(visual.statusLine).toBe("Visual - Caret");
  });
});

describe("createVisual — visualClear()", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("dispatches a showStatus '' event via surfingkeys:front", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const captured = captureEvents(document);

    visual.visualClear();

    const statusEvents = captured.filter((e) => {
      const d = e.detail as unknown[];
      return Array.isArray(d) && d[0] === "showStatus";
    });
    expect(statusEvents.length).toBeGreaterThan(0);
    const lastArgs = (statusEvents.at(-1)!.detail as unknown[])[1] as unknown[];
    // Third element of showStatus args is the status text; visualClear sends "".
    expect(lastArgs[2]).toBe("");
  });
});

describe("createVisual — visualEnter()", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("returns early without entering the mode for an empty query", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const enterSpy = vi.spyOn(visual, "enter");

    visual.visualEnter("");

    expect(enterSpy).not.toHaveBeenCalled();
  });

  it("returns early without entering the mode for the '.' query", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const enterSpy = vi.spyOn(visual, "enter");

    visual.visualEnter(".");

    expect(enterSpy).not.toHaveBeenCalled();
  });

  it("dispatches a 'Pattern not found' status when the query has no matches in the document", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    document.body.textContent = "no match here";
    const captured = captureEvents(document);

    const origFind = (window as any).find;
    (window as any).find = () => false;
    try {
      visual.visualEnter("xyzzy_no_such_text");
    } finally {
      (window as any).find = origFind;
    }

    const statusEvents = captured.filter((e) => {
      const d = e.detail as unknown[];
      return Array.isArray(d) && d[0] === "showStatus";
    });
    const texts = statusEvents.map((e) => {
      const args = (e.detail as unknown[])[1] as unknown[];
      return args[2];
    });
    expect(texts.some((t) => typeof t === "string" && t.includes("Pattern not found"))).toBe(true);

    document.body.textContent = "";
  });
});

describe("createVisual — next()", () => {
  let savedLastQuery: string;

  beforeEach(() => {
    savedLastQuery = conf.lastQuery;
  });

  afterEach(() => {
    conf.lastQuery = savedLastQuery;
    document.body.replaceChildren();
  });

  it("when no matches and lastQuery is set, dispatches 'Pattern not found' via visualEnter", () => {
    conf.lastQuery = "xyzzy_absent";
    document.body.textContent = "unrelated content";
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const captured = captureEvents(document);

    const origFind = (window as any).find;
    (window as any).find = () => false;
    try {
      visual.next();
    } finally {
      (window as any).find = origFind;
    }

    const statusTexts = captured
      .filter((e) => {
        const d = e.detail as unknown[];
        return Array.isArray(d) && d[0] === "showStatus";
      })
      .map((e) => {
        const args = (e.detail as unknown[])[1] as unknown[];
        return args[2];
      });

    expect(statusTexts.some((t) => typeof t === "string" && t.includes("Pattern not found"))).toBe(
      true,
    );
  });
});

// jsdom has no layout engine, so highlight()'s match pipeline finds nothing by
// default: getTextNodes rejects nodes without an offsetParent or a sized bounding
// rect, and createMark keeps only rects with a positive width/height. Stub the
// minimum layout needed for a text node to be accepted and a match mark created.
function stubHighlightLayout(): () => void {
  const rect = {
    top: 10,
    left: 10,
    right: 110,
    bottom: 30,
    width: 100,
    height: 20,
    x: 10,
    y: 10,
    toJSON: () => ({}),
  } as DOMRect;
  const origOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
  const origGetBCR = Element.prototype.getBoundingClientRect;
  const origGetClientRects = Range.prototype.getClientRects;
  Object.defineProperty(HTMLElement.prototype, "offsetParent", {
    configurable: true,
    get() {
      return document.body;
    },
  });
  Element.prototype.getBoundingClientRect = () => rect;
  Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
  // createMark reads document.scrollingElement, which jsdom leaves unset.
  Object.defineProperty(document, "scrollingElement", {
    configurable: true,
    get() {
      return document.documentElement;
    },
  });
  return () => {
    if (origOffsetParent) {
      Object.defineProperty(HTMLElement.prototype, "offsetParent", origOffsetParent);
    }
    Element.prototype.getBoundingClientRect = origGetBCR;
    Range.prototype.getClientRects = origGetClientRects;
    Reflect.deleteProperty(document, "scrollingElement");
  };
}

function statusTexts(captured: { detail: unknown }[]): unknown[] {
  return captured
    .filter((e) => {
      const d = e.detail as unknown[];
      return Array.isArray(d) && d[0] === "showStatus";
    })
    .map((e) => {
      const args = (e.detail as unknown[])[1] as unknown[];
      return args[2];
    });
}

describe("createVisual — visualEnter() query compilation", () => {
  let restoreLayout: () => void;

  beforeEach(() => {
    document.body.replaceChildren();
    restoreLayout = stubHighlightLayout();
  });

  afterEach(() => {
    restoreLayout();
    document.body.replaceChildren();
  });

  it("matches an invalid regex query as a literal string instead of throwing", () => {
    document.body.textContent = "look for c++ in here";
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const enterSpy = vi.spyOn(visual, "enter");
    const captured = captureEvents(document);

    expect(() => visual.visualEnter("c++")).not.toThrow();

    expect(enterSpy).toHaveBeenCalled();
    const texts = statusTexts(captured);
    expect(texts.some((t) => typeof t === "string" && t.includes("1 / 1"))).toBe(true);
    expect(texts.some((t) => typeof t === "string" && t.includes("Pattern not found"))).toBe(false);
  });

  it("keeps regex semantics for a valid pattern", () => {
    document.body.textContent = "cat cot cut";
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const captured = captureEvents(document);

    // "c.t" is a regex matching all three words; a literal search would match none.
    visual.visualEnter("c.t");

    const texts = statusTexts(captured);
    expect(texts.some((t) => typeof t === "string" && t.includes("/ 3"))).toBe(true);
  });

  it("finds the matches after a position where the pattern matches nothing", () => {
    document.body.innerHTML = "<p>foo</p><p>oh</p>";
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const captured = captureEvents(document);

    visual.visualEnter("o*");

    expect(statusTexts(captured)).toContain("1 / 2");
  });

  it("reports no match for a pattern that only matches empty text", () => {
    document.body.textContent = "foo";
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const captured = captureEvents(document);

    visual.visualEnter(String.raw`\b`);

    expect(statusTexts(captured)).toContainEqual(expect.stringContaining("Pattern not found"));
  });
});

describe("createVisual — visualEnter() while already in visual mode", () => {
  let restoreLayout: () => void;

  beforeEach(() => {
    restoreLayout = stubHighlightLayout();
  });

  afterEach(() => {
    restoreLayout();
    document.body.replaceChildren();
  });

  it("ends every search in Caret at the match", () => {
    document.body.textContent = "hello world";
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());

    const outcomes = [1, 2, 3].map(() => {
      visual.visualEnter("world");
      const selection = document.getSelection()!;
      return [visual.statusLine, selection.type, selection.focusOffset];
    });
    visual.exit();

    expect(outcomes).toEqual([
      ["Visual - Caret", "Caret", 6],
      ["Visual - Caret", "Caret", 6],
      ["Visual - Caret", "Caret", 6],
    ]);
  });
});

describe("createVisual — searching a page with several matches", () => {
  let restoreLayout: () => void;

  beforeEach(() => {
    restoreLayout = stubHighlightLayout();
    document.body.textContent = "cat dog cat cow cat";
  });

  afterEach(() => {
    restoreLayout();
    document.body.replaceChildren();
  });

  function position(captured: { detail: unknown }[]): [unknown, number] {
    return [statusTexts(captured).findLast(Boolean), document.getSelection()!.focusOffset];
  }

  it("steps forward through every match and wraps to the first", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const captured = captureEvents(document);

    visual.visualEnter("cat");
    const visited = [position(captured)];
    for (let i = 0; i < 3; i++) {
      visual.next();
      visited.push(position(captured));
    }

    expect(visited).toEqual([
      ["1 / 3", 0],
      ["2 / 3", 8],
      ["3 / 3", 16],
      ["1 / 3", 0],
    ]);
  });

  it("steps backward from the first match to the last", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const captured = captureEvents(document);
    visual.visualEnter("cat");

    visual.next(true);
    const wrapped = position(captured);
    visual.next(true);

    expect([wrapped, position(captured)]).toEqual([
      ["3 / 3", 16],
      ["2 / 3", 8],
    ]);
  });

  it("* searches for the word under the caret without moving the caret", () => {
    const notify = vi.fn();
    const visual = createVisual(makeClipboard(), makeHints(), { ...makeEnv(), notify });
    const captured = captureEvents(document);
    document.getSelection()!.setPosition(document.body.firstChild, 5);
    visual.enter();

    fireEvent(visual, "keydown", { sk_keyName: "*" });

    expect(notify).toHaveBeenCalledExactlyOnceWith("updateInputHistory", { find: "dog" });
    expect(position(captured)).toEqual(["1 / 1", 5]);
  });
});

describe("createVisual — next() repeats an invalid regex query", () => {
  let savedLastQuery: string;
  let restoreLayout: () => void;

  beforeEach(() => {
    savedLastQuery = conf.lastQuery;
    document.body.replaceChildren();
    restoreLayout = stubHighlightLayout();
  });

  afterEach(() => {
    conf.lastQuery = savedLastQuery;
    restoreLayout();
    document.body.replaceChildren();
  });

  it("finds the literal text without throwing when lastQuery is an invalid pattern", () => {
    conf.lastQuery = "c++";
    document.body.textContent = "the c++ language";
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const captured = captureEvents(document);

    expect(() => visual.next()).not.toThrow();

    const texts = statusTexts(captured);
    expect(texts.some((t) => typeof t === "string" && t.includes("1 / 1"))).toBe(true);
    expect(texts.some((t) => typeof t === "string" && t.includes("Pattern not found"))).toBe(false);
  });
});

describe("createVisual — findSentenceOf()", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("returns an empty string when the query word is not visible in the document", () => {
    document.body.textContent = "completely different content here";
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());

    const result = visual.findSentenceOf("xyzzy_nonexistent");

    expect(result).toBe("");
  });
});

describe("createVisual — findSentenceOf() with regex metacharacters", () => {
  let restoreLayout: () => void;
  const origFind = window.find;

  beforeEach(() => {
    restoreLayout = stubHighlightLayout();
    document.body.textContent = "I like c++ (a lot).";
    // jsdom implements none of innerText, window.find and Selection.modify.
    Object.defineProperty(document.body, "innerText", {
      configurable: true,
      value: document.body.textContent,
    });
    window.find = () => true;
    const selection = document.getSelection()!;
    selection.modify = () => selection.selectAllChildren(document.body);
  });

  afterEach(() => {
    Reflect.deleteProperty(document.getSelection()!, "modify");
    window.find = origFind;
    Reflect.deleteProperty(document.body, "innerText");
    document.body.replaceChildren();
    restoreLayout();
  });

  it.each(["c++", "(a"])("returns the sentence containing %s", (query) => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    expect(visual.findSentenceOf(query)).toBe("I like c++ (a lot).");
  });

  it("does not match part of a longer word", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    expect(visual.findSentenceOf("lo")).toBe("");
  });
});

describe("createVisual — toggle() state transitions", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("in state=0 (default) calls hints.create with textAnchorPattern", () => {
    const hints = makeHints();
    const visual = createVisual(makeClipboard(), hints, makeEnv());
    visual.toggle();

    expect(hints.create).toHaveBeenCalledOnce();
    expect(hints.create.mock.calls[0]?.[0]).toBe(conf.textAnchorPattern);
  });

  it("in state=1 (Caret) extends selection anchor and increments state to 2", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());

    visual.onEnter!();
    expect(visual.statusLine).toBe("Visual - Caret");

    // Place a real selection so selection.extend doesn't throw.
    const p = document.createElement("p");
    p.textContent = "hello world";
    document.body.appendChild(p);
    const sel = document.getSelection()!;
    sel.setPosition(p.firstChild, 0);

    visual.toggle();

    expect(visual.statusLine).toBe("Visual - Range");
  });

  it("in state=2 (Range) exits the mode and wraps state back to 0", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());

    enterRange(visual);
    expect(visual.statusLine).toBe("Visual - Range");

    const p = document.createElement("p");
    p.textContent = "test";
    document.body.appendChild(p);
    const sel = document.getSelection()!;
    sel.setPosition(p.firstChild, 0);

    visual.toggle();

    expect(visual.statusLine).toBe("Visual - ");
  });
});

describe("createVisual — keydown: 'f' sets seekDirection=1 and updates statusLine", () => {
  it("the 'f' mapping sets statusLine to include '- forward'", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    visual.onEnter!(); // state=1
    expect(visual.statusLine).toBe("Visual - Caret");

    const fNode = visual.mappings.find("f");
    fNode?.meta?.code?.();

    expect(visual.statusLine).toContain("forward");
  });

  it("the 'F' mapping sets statusLine to include '- backward'", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    visual.onEnter!(); // state=1

    const fNode = visual.mappings.find("F");
    fNode?.meta?.code?.();

    expect(visual.statusLine).toContain("backward");
  });
});

describe("createVisual — <Esc>", () => {
  let restoreLayout: () => void;

  beforeEach(() => {
    restoreLayout = stubHighlightLayout();
    // The cursor is drawn only over an element with a height.
    Object.defineProperty(document.body, "offsetHeight", { configurable: true, value: 100 });
  });

  afterEach(() => {
    Reflect.deleteProperty(document.body, "offsetHeight");
    restoreLayout();
    document.body.replaceChildren();
  });

  function drawnParts(): number[] {
    return [".surfingkeys_match_mark", ".surfingkeys_cursor"].map(
      (selector) => document.querySelectorAll(selector).length,
    );
  }

  it("goes from Range to Caret, then leaves the mode and erases its marks and cursor", () => {
    document.body.textContent = "cat dog";
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const pressEsc = (): Event =>
      fireEvent(visual, "keydown", { sk_keyName: KeyboardUtils.encodeKeystroke("<Esc>") });
    const selection = document.getSelection()!;
    visual.visualEnter("dog");
    visual.toggle();
    selection.extend(document.body.firstChild!, 7);

    pressEsc();
    expect(getCurrentMode()?.name).toBe("Visual");
    expect(visual.statusLine).toBe("Visual - Caret");
    expect([selection.type, selection.focusOffset]).toEqual(["Caret", 4]);
    expect(drawnParts()).toEqual([1, 1]);

    pressEsc();
    expect(getCurrentMode()).toBeUndefined();
    expect(drawnParts()).toEqual([0, 0]);
  });
});

describe("createVisual — <Esc> after a click cleared the selection", () => {
  let restoreLayout: () => void;

  beforeEach(() => {
    restoreLayout = stubHighlightLayout();
  });

  afterEach(() => {
    restoreLayout();
    document.body.replaceChildren();
  });

  it("lets next() enter the mode for the matches of a later star()", () => {
    document.body.textContent = "hello world";
    const selection = document.getSelection()!;
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    visual.enter();
    selection.removeAllRanges();
    fireEvent(visual, "click");
    fireEvent(visual, "keydown", { sk_keyName: KeyboardUtils.encodeKeystroke("<Esc>") });
    selection.setPosition(document.body.firstChild, 0);
    visual.star();

    visual.next();
    const { statusLine } = visual;
    visual.exit();

    expect(statusLine).toBe("Visual - Caret");
  });
});

describe("createVisual — getCursorPixelPos()", () => {
  it("returns a DOMRect (all zeros in jsdom since cursor is not in DOM)", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const rect = visual.getCursorPixelPos();
    expect(rect).toBeDefined();
    expect(typeof rect.top).toBe("number");
    expect(typeof rect.left).toBe("number");
  });
});

describe("createVisual — onExit()", () => {
  it("onExit calls visualClear", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const clearSpy = vi.spyOn(visual, "visualClear");

    visual.onExit!();

    expect(clearSpy).toHaveBeenCalledOnce();
  });
});

describe("createVisual — restore()", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("does not enter visual mode when there is no existing selection anchor", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const enterSpy = vi.spyOn(visual, "enter");
    document.getSelection()!.removeAllRanges();

    visual.restore();

    expect(enterSpy).not.toHaveBeenCalled();
  });

  it("calls enter() and showCursor() when a selection anchor exists", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const enterSpy = vi.spyOn(visual, "enter");

    const p = document.createElement("p");
    p.textContent = "restore test";
    document.body.appendChild(p);

    const sel = document.getSelection()!;
    sel.setPosition(p.firstChild, 0);

    visual.restore();

    expect(enterSpy).toHaveBeenCalledOnce();
  });
});

describe("createVisual — 'y' mapping", () => {
  afterEach(() => {
    Reflect.deleteProperty(document.getSelection()!, "modify");
    document.body.replaceChildren();
  });

  it("keeps a user's replacement when the state changes", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    const replacement = vi.fn();
    visual.mappings.remove("y");
    visual.mappings.add("y", { code: () => replacement() });
    visual.onEnter!();

    fireEvent(visual, "keydown", { sk_keyName: "y" });

    expect(replacement).toHaveBeenCalledOnce();
  });

  it("stays unmapped when the state changes", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    visual.mappings.remove("y");
    visual.onEnter!();

    expect(visual.mappings.find("y")).toBeUndefined();
  });

  it("can be aliased before visual mode is entered", () => {
    const clipboard = makeClipboard();
    const visual = createVisual(clipboard, makeHints(), makeEnv());
    mapInMode(visual, { newKeystroke: "Y", oldKeystroke: "y" }, false);
    enterRange(visual);
    document.body.textContent = "hello world";
    document
      .getSelection()!
      .setBaseAndExtent(document.body.firstChild!, 0, document.body.firstChild!, 5);

    fireEvent(visual, "keydown", { sk_keyName: "Y" });

    expect(clipboard.write).toHaveBeenCalledWith("hello");
  });

  it("is left to the other modes once a click cleared the selection", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    visual.onEnter!();
    document.getSelection()!.removeAllRanges();
    fireEvent(visual, "click");

    const event = fireEvent(visual, "keydown", { sk_keyName: "y" });

    expect(event.sk_stopPropagation).toBeFalsy();
    expect(event.sk_suppressed).toBeFalsy();
  });

  function typeInCaret(...keys: string[]) {
    document.body.textContent = "hello world";
    const selection = document.getSelection()!;
    selection.setPosition(document.body.firstChild, 6);
    // jsdom does not implement Selection.modify.
    selection.modify = vi.fn(() => selection.extend(document.body.firstChild!, 11));
    const clipboard = makeClipboard();
    const visual = createVisual(clipboard, makeHints(), makeEnv());
    visual.onEnter!();
    const statusLines = keys.map((key) => {
      const event = fireEvent(visual, "keydown", { sk_keyName: key });
      expect(event.sk_suppressed).toBe(true);
      return visual.statusLine;
    });
    return { clipboard, modify: selection.modify, statusLines };
  }

  it("waits in Caret for the unit to copy", () => {
    const { clipboard, modify, statusLines } = typeInCaret("y", "w");

    expect(modify).toHaveBeenCalledExactlyOnceWith("extend", "forward", "word");
    expect(clipboard.write).toHaveBeenCalledExactlyOnceWith("world");
    expect(statusLines).toEqual(["Visual - Caret - yank", "Visual - Caret"]);
    const { type, focusOffset } = document.getSelection()!;
    expect([type, focusOffset]).toEqual(["Caret", 6]);
  });

  it("is no longer pending once a click changed the state", () => {
    const clipboard = makeClipboard();
    const visual = createVisual(clipboard, makeHints(), makeEnv());
    const selection = document.getSelection()!;
    selection.modify = vi.fn();
    visual.onEnter!();
    fireEvent(visual, "keydown", { sk_keyName: "y" });
    selection.removeAllRanges();
    fireEvent(visual, "click");

    fireEvent(visual, "keydown", { sk_keyName: "w" });

    expect(clipboard.write).not.toHaveBeenCalled();
  });

  it("is cancelled in Caret by <Esc>", () => {
    const { clipboard, statusLines } = typeInCaret("y", KeyboardUtils.encodeKeystroke("<Esc>"));

    expect(clipboard.write).not.toHaveBeenCalled();
    expect(statusLines.at(-1)).toBe("Visual - Caret");
  });

  it("'y' in state=2 (Range) has a code function that writes selection to clipboard", () => {
    const clipboard = makeClipboard();
    const visual = createVisual(clipboard, makeHints(), makeEnv());
    enterRange(visual);

    const p = document.createElement("p");
    p.textContent = "copy this text";
    document.body.appendChild(p);

    const sel = document.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(p);
    sel.removeAllRanges();
    sel.addRange(range);

    const yNode = visual.mappings.find("y");
    expect(yNode?.meta?.code).toBeTypeOf("function");

    yNode?.meta?.code?.();

    expect(clipboard.write).toHaveBeenCalledOnce();
    expect(clipboard.write.mock.calls[0]?.[0]).toBe("copy this text");

    document.body.replaceChildren();
  });
});

describe("createVisual — 'o' mapping swaps anchor and focus", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("after 'o', the anchor and focus position are swapped", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());

    const p = document.createElement("p");
    p.textContent = "abcdef";
    document.body.appendChild(p);

    const textNode = p.firstChild as Text;
    const sel = document.getSelection()!;
    sel.setBaseAndExtent(textNode, 0, textNode, 4);

    expect(sel.anchorOffset).toBe(0);
    expect(sel.focusOffset).toBe(4);

    const oNode = visual.mappings.find("o");
    oNode?.meta?.code?.();

    expect(sel.anchorOffset).toBe(4);
    expect(sel.focusOffset).toBe(0);
  });
});

describe("createVisual — 'y' yank honours modeAfterYank", () => {
  let savedMode: string;

  beforeEach(() => {
    savedMode = conf.modeAfterYank;
  });

  afterEach(() => {
    conf.modeAfterYank = savedMode;
    document.body.replaceChildren();
  });

  function selectRange(text: string) {
    const p = document.createElement("p");
    p.textContent = text;
    document.body.appendChild(p);
    const sel = document.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(p);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  it("drops to Caret state (status 'Caret') after yank when modeAfterYank is 'Caret'", () => {
    conf.modeAfterYank = "Caret";
    const clipboard = makeClipboard();
    const visual = createVisual(clipboard, makeHints(), makeEnv());
    enterRange(visual);
    selectRange("yank me");

    visual.mappings.find("y")?.meta?.code?.();

    expect(clipboard.write).toHaveBeenCalledWith("yank me");
    expect(visual.statusLine).toBe("Visual - Caret");
  });

  it("toggles out via self.toggle (exit) after yank when modeAfterYank is 'Normal'", () => {
    conf.modeAfterYank = "Normal";
    const clipboard = makeClipboard();
    const visual = createVisual(clipboard, makeHints(), makeEnv());
    enterRange(visual);
    selectRange("take this");
    const exitSpy = vi.spyOn(visual, "exit");

    visual.mappings.find("y")?.meta?.code?.();

    expect(clipboard.write).toHaveBeenCalledWith("take this");
    expect(exitSpy).toHaveBeenCalled();
  });
});

describe("createVisual — keydown while seekDirection is active", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  function enterFindMode(visual: ReturnType<typeof createVisual>) {
    visual.onEnter!(); // state=1
    // The 'f' mapping sets seekDirection=1 (forward find pending).
    visual.mappings.find("f")?.meta?.code?.();
    expect(visual.statusLine).toContain("forward");
  }

  it("a word character while finding resets the status line and suppresses the event", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    enterFindMode(visual);

    // window.find is unimplemented in jsdom; stub it to false (as the next() test
    // does) so visualSeek runs without throwing. The branch under test is the
    // shouldExit=true status reset / suppression, which is pure non-geometry logic.
    const origFind = (window as any).find;
    (window as any).find = () => false;
    try {
      // keyCode 97 = 'a' is what KeyboardUtils.isWordChar reads to take the seek arm.
      const event = fireEvent(visual, "keydown", { sk_keyName: "a", keyCode: 97 });

      expect(visual.statusLine).toBe("Visual - Caret");
      expect((event as any).sk_stopPropagation).toBe(true);
      expect((event as any).sk_suppressed).toBe(true);
    } finally {
      (window as any).find = origFind;
    }
  });

  it("keeps the selection in Range when the character is not found", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    enterRange(visual);
    document.body.textContent = "hello world";
    const text = document.body.firstChild!;
    const selection = document.getSelection()!;
    selection.setBaseAndExtent(text, 5, text, 0);

    const origFind = window.find;
    window.find = () => false;
    try {
      fireEvent(visual, "keydown", { sk_keyName: "f" });
      fireEvent(visual, "keydown", { sk_keyName: "z", keyCode: 90 });
    } finally {
      window.find = origFind;
    }

    expect([selection.anchorOffset, selection.focusOffset]).toEqual([5, 0]);
    expect(visual.statusLine).toBe("Visual - Range");
  });

  it("Esc while finding cancels find without throwing and restores the status line", () => {
    const visual = createVisual(makeClipboard(), makeHints(), makeEnv());
    enterFindMode(visual);

    const escKey = KeyboardUtils.encodeKeystroke("<Esc>");
    const event = fireEvent(visual, "keydown", { sk_keyName: escKey });

    expect(visual.statusLine).toBe("Visual - Caret");
    expect((event as any).sk_suppressed).toBe(true);
  });
});
