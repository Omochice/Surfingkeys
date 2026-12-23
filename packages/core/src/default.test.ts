import { flush } from "@sk/test-support/helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EngineEnv } from "./engineEnv";
import { repeatCount } from "./repeatCount";

const seam = vi.hoisted(() => {
  const notify = vi.fn();
  const request = vi.fn(() => new Promise<any>(() => {}));
  return {
    notify,
    request,
    getBrowserName: vi.fn(() => "Chrome"),
    reportError: vi.fn(),
    dispatchSKEvent: vi.fn(),
    tabOpenLink: vi.fn(),
    runtimeConf: {
      lastKeys: ["se"],
      textAnchorPattern: /x/g,
      clickablePattern: /y/g,
      clickableSelector: "",
    },
    getWordUnderCursor: vi.fn((): string | null => "word"),
    utils: {
      getCssSelectorsOfEditable: vi.fn(() => "input"),
      getLargeElements: vi.fn(() => []),
      getTextNodePos: vi.fn(() => ({ top: 0, left: 0 })),
      htmlEncode: vi.fn((s: string) => s),
      regExpReplacer: vi.fn((_k: string, v: unknown) => v),
      removeAttributes: vi.fn(),
      setSanitizedContent: vi.fn(),
      showBanner: vi.fn(),
      showPopup: vi.fn(),
      toggleQuote: vi.fn(),
    },
  };
});

vi.mock("./conf", () => ({
  conf: seam.runtimeConf,
}));

vi.mock("./events", () => ({
  dispatchSKEvent: seam.dispatchSKEvent,
}));

vi.mock("./utils", () => seam.utils);

vi.mock("./wordUnderCursor", () => ({ getWordUnderCursor: seam.getWordUnderCursor }));

vi.mock("./report", () => ({ reportError: seam.reportError }));

import { applyDefaultMappings, registerDefaultExtras } from "./applyDefaultMappings";
import createDefaultMappings from "./default";

// surfingkeys is a live getter so the per-test globalThis.chrome swaps below are
// reflected at handler-invocation time.
const makeEnv = (): EngineEnv => ({
  notify: seam.notify,
  request: seam.request,
  getBrowserName: seam.getBrowserName,
  isInUIFrame: () => false,
  reportIssue: () => {},
  tabOpenLink: seam.tabOpenLink,
  getExtensionURL: (path: string) => path,
  log: () => {},
  get surfingkeys() {
    return chrome.surfingkeys;
  },
});

// The shared setup installs globalThis.chrome once; tests below swap it for their own stub, so the
// original is restored rather than deleted, which would strand every later test without it.
const installedChrome: unknown = Reflect.get(globalThis, "chrome");

afterEach(() => {
  Reflect.set(globalThis, "chrome", installedChrome);
});

type Registration = {
  mode: string;
  annotation: string | string[];
  cb: (...args: unknown[]) => unknown;
  options: unknown;
};

function autoMock(): any {
  const cache: Record<string, ReturnType<typeof vi.fn>> = {};
  return new Proxy(
    {},
    {
      get(_t, prop: string) {
        cache[prop] ??= vi.fn(() => Promise.resolve(0));
        return cache[prop];
      },
    },
  );
}

let registry: Map<string, Registration>;
let allRegs: Array<Registration & { keys: string }>;
let remaps: unknown[][];
let ctx: any;
let api: any;

beforeEach(() => {
  vi.clearAllMocks();
  registry = new Map();
  allRegs = [];
  remaps = [];
  const record = (mode: string) => (keys: string, cb: any, options: any) => {
    const annotation = options?.annotation;
    registry.set(keys, { mode, annotation, cb, options });
    allRegs.push({ keys, mode, annotation, cb, options });
  };
  api = {
    mapkey: record("normal"),
    imapkey: record("insert"),
    vmapkey: record("visual"),
    cmap: vi.fn((a: string, b: string) => remaps.push(["cmap", a, b])),
    map: vi.fn((...args: unknown[]) => remaps.push(["map", ...args])),
    addSearchAlias: vi.fn(),
    searchSelectedWith: vi.fn(),
  };
  ctx = {
    clipboard: autoMock(),
    normal: autoMock(),
    hints: autoMock(),
    visual: autoMock(),
    front: autoMock(),
  };
  applyDefaultMappings(api, createDefaultMappings(ctx, makeEnv(), api.searchSelectedWith));
  registerDefaultExtras(api);
});

const fire = (key: string) => registry.get(key)!.cb();

describe("default mappings registration", () => {
  it("binds a representative set of normal-mode keys", () => {
    for (const key of ["[[", "]]", "T", "?", "i", "f", "v", "m", "'", "r", "x", "t", "b"]) {
      expect(registry.has(key)).toBe(true);
    }
  });

  it("records the feature-group annotation verbatim", () => {
    expect(registry.get("T")!.annotation).toBe("Choose a tab");
    expect(registry.get("x")!.annotation).toBe("Close current tab");
  });

  it("binds Toggle-quotes to <Ctrl-'> in insert mode", () => {
    const insertBinding = allRegs.find((r) => r.keys === "<Ctrl-'>" && r.mode === "insert");
    expect(insertBinding).toBeDefined();
    expect(insertBinding!.annotation).toBe("Toggle quotes in an input element");
  });
});

describe("notify-delegating keys", () => {
  const cases: Array<[string, string, unknown?]> = [
    ["zr", "setZoom", { zoomFactor: 0 }],
    ["zi", "setZoom", { zoomFactor: 0.1 }],
    ["zo", "setZoom", { zoomFactor: -0.1 }],
    ["ZZ", "createSession", { name: "LAST", quitAfterSaved: true }],
    ["ZR", "openSession", { name: "LAST" }],
    ["<Alt-p>", "togglePinTab"],
    ["<Alt-m>", "muteTab"],
    ["B", "historyTab", { backward: true }],
    ["F", "historyTab", { backward: false }],
    ["<Ctrl-6>", "goToLastTab"],
    ["gT", "historyTab", { index: 0 }],
    ["gt", "historyTab", { index: -1 }],
    ["r", "reloadTab", { nocache: false }],
    ["x", "closeTab"],
    ["yt", "duplicateTab"],
    ["yT", "duplicateTab", { active: false }],
    ["X", "openLast"],
    ["gs", "viewSource", { tab: { tabbed: true } }],
    ["<<", "moveTab", { step: -1 }],
    [">>", "moveTab", { step: 1 }],
    ["gxx", "tabOnly"],
    [";gw", "gatherWindows"],
    ["gxt", "closeTabLeft"],
    ["gxT", "closeTabRight"],
    ["gx0", "closeTabsToLeft"],
    ["gx$", "closeTabsToRight"],
    ["gxp", "closeAudibleTab"],
    [";cq", "clearQueueURLs"],
    [";j", "closeDownloadsShelf", { clearHistory: true }],
    [";dh", "deleteHistoryOlderThan", { days: 30 }],
    [";db", "removeBookmark"],
  ];

  it.each(cases)("%s sends the %s message", (key, subject, arg) => {
    fire(key);
    if (arg === undefined) {
      expect(seam.notify).toHaveBeenLastCalledWith(subject);
    } else {
      expect(seam.notify).toHaveBeenLastCalledWith(subject, arg);
    }
  });
});

describe("front-delegating keys", () => {
  it("T opens the tab chooser", () => {
    fire("T");
    expect(ctx.front.chooseTab).toHaveBeenCalled();
  });

  it("? shows usage", () => {
    fire("?");
    expect(ctx.front.showUsage).toHaveBeenCalled();
  });

  const omnibar: Array<[string, unknown]> = [
    ["H", { type: "TabURLs" }],
    ["om", { type: "VIMarks" }],
    [":", { type: "Commands" }],
    ["t", { type: "URLs" }],
    ["go", { type: "URLs", tabbed: false }],
    ["b", { type: "Bookmarks" }],
    ["oh", { type: "History" }],
    ["W", { type: "Windows" }],
    ["ox", { type: "RecentlyClosed" }],
    [";x", { type: "CloseTabs" }],
    [";gt", { type: "Tabs", extra: { action: "gather" } }],
  ];

  it.each(omnibar)("%s opens the omnibar with the right type", (key, arg) => {
    fire(key);
    expect(ctx.front.openOmnibar).toHaveBeenLastCalledWith(arg);
  });
});

describe("iframe front lacking content-only members", () => {
  const wireIframeLikeMappings = () => {
    const iframeRegistry = new Map<string, Registration>();
    const record = (mode: string) => (keys: string, cb: any, options: any) => {
      const annotation = options?.annotation;
      iframeRegistry.set(`${mode}:${keys}`, { mode, annotation, cb, options });
    };
    const iframeApi: any = {
      mapkey: record("normal"),
      imapkey: record("insert"),
      vmapkey: record("visual"),
      cmap: vi.fn(),
      map: vi.fn(),
      addSearchAlias: vi.fn(),
      searchSelectedWith: vi.fn(),
    };
    const iframeCtx: any = {
      clipboard: autoMock(),
      normal: autoMock(),
      hints: autoMock(),
      visual: autoMock(),
      front: {
        openOmnibar: vi.fn(),
        chooseTab: vi.fn(),
        showUsage: vi.fn(),
        toggleStatus: vi.fn(),
      },
    };
    applyDefaultMappings(
      iframeApi,
      createDefaultMappings(iframeCtx, makeEnv(), iframeApi.searchSelectedWith),
    );
    return { iframeRegistry, iframeCtx };
  };

  it("Q opens the omnibar in OmniQuery mode via the shared surface", () => {
    const { iframeRegistry, iframeCtx } = wireIframeLikeMappings();
    iframeRegistry.get("normal:Q")!.cb();
    expect(iframeCtx.front.openOmnibar).toHaveBeenCalledWith({
      type: "OmniQuery",
      extra: "word",
      style: "opacity: 0.8;",
    });
  });

  it("q (performInlineQuery) does not throw", () => {
    const { iframeRegistry } = wireIframeLikeMappings();
    expect(() => iframeRegistry.get("visual:q")!.cb()).not.toThrow();
  });

  it("cq does not create hints that could never resolve", () => {
    const { iframeRegistry, iframeCtx } = wireIframeLikeMappings();
    iframeRegistry.get("normal:cq")!.cb();
    expect(iframeCtx.hints.create).not.toHaveBeenCalled();
  });
});

describe("visual-delegating keys", () => {
  it("V restores visual mode", () => {
    fire("V");
    expect(ctx.visual.restore).toHaveBeenCalled();
  });

  it("* stars the selection then toggles visual mode", () => {
    fire("*");
    expect(ctx.visual.star).toHaveBeenCalled();
    expect(ctx.visual.toggle).toHaveBeenCalled();
  });

  it("n advances to the next match forward", () => {
    fire("n");
    expect(ctx.visual.next).toHaveBeenLastCalledWith(false);
  });

  it("N advances to the next match backward", () => {
    fire("N");
    expect(ctx.visual.next).toHaveBeenLastCalledWith(true);
  });

  it("zv toggles visual mode onto a whole element", () => {
    fire("zv");
    expect(ctx.visual.toggle).toHaveBeenLastCalledWith("z");
  });
});

describe("clipboard-writing keys", () => {
  it("yy copies the full page URL", () => {
    fire("yy");
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith(window.location.href);
  });

  it("yh copies only the host", () => {
    fire("yh");
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith(window.location.host);
  });

  it("yl copies the document title", () => {
    document.title = "A Test Page";
    fire("yl");
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("A Test Page");
  });

  it("ys copies the page source as outer HTML", () => {
    fire("ys");
    const written = ctx.clipboard.write.mock.calls.at(-1)![0];
    expect(written).toContain("<html");
  });
});

describe("tabOpenLink keys (Chrome)", () => {
  it.each([
    ["on", "chrome://newtab/"],
    ["ga", "chrome://help/"],
    ["gb", "chrome://bookmarks/"],
    ["gc", "chrome://cache/"],
    ["gd", "chrome://downloads/"],
    ["gh", "chrome://history/"],
    ["gk", "chrome://settings/cookies"],
    ["ge", "chrome://extensions/"],
    [";i", "chrome://inspect/#devices"],
    [";e", "/options.html"],
  ])("%s opens %s", (key, url) => {
    fire(key);
    expect(seam.tabOpenLink).toHaveBeenLastCalledWith(url);
  });
});

describe("request keys that pass a response handler", () => {
  const cases: Array<[string, string, unknown]> = [
    ["yj", "getSettings", { key: "RAW" }],
    ["yQ", "getSettings", { key: "OmniQueryHistory" }],
    ["gp", "getTabs", { queryInfo: { audible: true } }],
    ["yd", "getDownloads", { query: { state: "in_progress" } }],
    [";yh", "getHistory", {}],
  ];

  it.each(cases)("%s sends %s with the expected payload", (key, subject, arg) => {
    fire(key);
    expect(seam.request).toHaveBeenLastCalledWith(subject, arg);
  });
});

describe("history navigation keys", () => {
  it("S goes one entry back", () => {
    const go = vi.spyOn(window.history, "go").mockImplementation(() => {});
    fire("S");
    expect(go).toHaveBeenLastCalledWith(-1);
    go.mockRestore();
  });

  it("D goes one entry forward", () => {
    const go = vi.spyOn(window.history, "go").mockImplementation(() => {});
    fire("D");
    expect(go).toHaveBeenLastCalledWith(1);
    go.mockRestore();
  });
});

describe("directly-wired keys reference the mode method", () => {
  it("[[ and ]] are bound straight to the page-nav helpers", () => {
    expect(registry.get("[[")!.cb).toBe(ctx.hints.previousPage);
    expect(registry.get("]]")!.cb).toBe(ctx.hints.nextPage);
  });

  it("m and ' are bound straight to the VIMark helpers", () => {
    expect(registry.get("m")!.cb).toBe(ctx.normal.addVIMark);
    expect(registry.get("'")!.cb).toBe(ctx.normal.jumpVIMark);
  });
});

describe("more mode delegations", () => {
  it("Q opens the omnibar in OmniQuery mode for the word under the cursor", () => {
    fire("Q");
    expect(ctx.front.openOmnibar).toHaveBeenCalledWith({
      type: "OmniQuery",
      extra: "word",
      style: "opacity: 0.8;",
    });
  });

  it("gi opens the input hint layer", () => {
    fire("gi");
    expect(ctx.hints.createInputLayer).toHaveBeenCalled();
  });

  it(";m mouses out the last element", () => {
    fire(";m");
    expect(ctx.hints.mouseoutLastElement).toHaveBeenCalled();
  });

  it("v toggles visual mode", () => {
    fire("v");
    expect(ctx.visual.toggle).toHaveBeenCalled();
  });

  it("i creates hints over editable elements wired to the click dispatcher", () => {
    fire("i");
    expect(ctx.hints.create).toHaveBeenLastCalledWith("input", ctx.hints.dispatchMouseClick);
  });

  it("q creates hints over images and buttons", () => {
    fire("q");
    expect(ctx.hints.create).toHaveBeenLastCalledWith("img, button", ctx.hints.dispatchMouseClick);
  });

  it("oi opens an incognito window for the current URL", () => {
    fire("oi");
    expect(seam.notify).toHaveBeenLastCalledWith("openIncognito", { url: window.location.href });
  });

  it("af opens a link in an active new tab", () => {
    fire("af");
    expect(ctx.hints.create).toHaveBeenLastCalledWith("", ctx.hints.dispatchMouseClick, {
      tabbed: true,
      active: true,
    });
  });

  it("gf opens a link in a non-active new tab", () => {
    fire("gf");
    expect(ctx.hints.create).toHaveBeenLastCalledWith("", ctx.hints.dispatchMouseClick, {
      tabbed: true,
      active: false,
    });
  });

  it("cf opens multiple links in new tabs", () => {
    fire("cf");
    expect(ctx.hints.create).toHaveBeenLastCalledWith("", ctx.hints.dispatchMouseClick, {
      multipleHits: true,
    });
  });

  it("<Ctrl-j> creates mouse-out hints", () => {
    fire("<Ctrl-j>");
    expect(ctx.hints.create).toHaveBeenLastCalledWith("", ctx.hints.dispatchMouseClick, {
      mouseEvents: ["mouseout"],
    });
  });

  it("L enters regional hints over the large elements", () => {
    fire("L");
    expect(ctx.hints.create).toHaveBeenLastCalledWith([], expect.any(Function), {
      regionalHints: true,
    });
  });

  it("O creates hints over the clickable pattern with a status line", () => {
    fire("O");
    expect(ctx.hints.create).toHaveBeenLastCalledWith(
      seam.runtimeConf.clickablePattern,
      expect.any(Function),
      { statusLine: "Open detected links from text" },
    );
  });

  it(";fs hints the refreshed scrollable elements", () => {
    fire(";fs");
    expect(ctx.normal.refreshScrollableElements).toHaveBeenCalled();
    expect(ctx.hints.create).toHaveBeenLastCalledWith(
      expect.anything(),
      ctx.hints.dispatchMouseClick,
    );
  });

  it("<Ctrl-u>/<Ctrl-d> feed 20-line jumps to visual mode", () => {
    fire("<Ctrl-u>");
    expect(ctx.visual.feedkeys).toHaveBeenLastCalledWith("20k");
    fire("<Ctrl-d>");
    expect(ctx.visual.feedkeys).toHaveBeenLastCalledWith("20j");
  });
});

describe(". repeats the last action", () => {
  const saved = seam.runtimeConf.lastKeys;
  afterEach(() => {
    seam.runtimeConf.lastKeys = saved;
    vi.useRealTimers();
  });

  it("feeds the first recorded key back to normal mode", () => {
    seam.runtimeConf.lastKeys = ["se"];
    fire(".");
    expect(ctx.normal.feedkeys).toHaveBeenLastCalledWith("se");
  });

  it("replays a recorded Hints sub-sequence after its delay", () => {
    vi.useFakeTimers();
    seam.runtimeConf.lastKeys = ["f", "Hints\tBA"];
    fire(".");
    expect(ctx.normal.feedkeys).toHaveBeenLastCalledWith("f");
    vi.advanceTimersByTime(300);
    expect(ctx.hints.feedkeys).toHaveBeenLastCalledWith("BA");
  });
});

describe("yf copies form data as JSON", () => {
  afterEach(() => document.body.replaceChildren());

  it("serializes each form's fields keyed by method::path", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/submit";
    const input = document.createElement("input");
    input.name = "alpha";
    input.value = "1";
    form.appendChild(input);
    document.body.appendChild(form);

    fire("yf");

    const written = ctx.clipboard.write.mock.calls.at(-1)![0];
    expect(written).toContain("get::/submit");
    expect(written).toContain('"alpha": "1"');
  });
});

describe("hint-yank keys copy the picked element's text", () => {
  const lastHintCallback = () => {
    const calls = ctx.hints.create.mock.calls;
    return calls.at(-1)[1] as (el: any) => void;
  };

  it("ya copies a link's href", () => {
    fire("ya");
    lastHintCallback()({ href: "https://example.com/page" });
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("https://example.com/page");
  });

  it("yi copies an input's value", () => {
    fire("yi");
    lastHintCallback()({ value: "typed text" });
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("typed text");
  });

  it("yq copies a pre element's text", () => {
    fire("yq");
    lastHintCallback()({ innerText: "code block" });
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("code block");
  });
});

describe("search aliases", () => {
  it("registers the built-in engines", () => {
    const aliases = api.addSearchAlias.mock.calls.map((c: unknown[]) => c[0]);
    expect(aliases).toEqual(["g", "d", "b", "e", "w", "s", "h", "y"]);
  });

  it("wires Google to its search URL", () => {
    const google = api.addSearchAlias.mock.calls.find((c: unknown[]) => c[0] === "g");
    expect(google[1]).toBe("https://www.google.com/search?q=");
    expect(google[2].prompt).toBe("google");
  });

  it("Google's suggestion parser extracts the completion list", () => {
    const google = api.addSearchAlias.mock.calls.find((c: unknown[]) => c[0] === "g");
    const parse = google[2].parseSuggestion;
    expect(parse({ text: '["query",["alpha","beta"]]' })).toEqual(["alpha", "beta"]);
  });
});

describe("remaps", () => {
  it("maps g0/g$ to tab edges and remaps arrow keys in command mode", () => {
    expect(remaps).toContainEqual([
      "map",
      "g0",
      ":feedkeys 99E",
      { annotation: "Go to the first tab", group: "tabs" },
    ]);
    expect(remaps).toContainEqual(["cmap", "<ArrowDown>", "<Ctrl-n>"]);
  });
});

describe(";ql shows last action via showPopup", () => {
  it("passes the decoded keystroke(s) through htmlEncode and showPopup", () => {
    seam.runtimeConf.lastKeys = ["se"];
    seam.utils.htmlEncode.mockReturnValueOnce("se-encoded");
    fire(";ql");
    expect(seam.utils.showPopup).toHaveBeenLastCalledWith("se-encoded");
    expect(seam.utils.htmlEncode).toHaveBeenCalled();
  });
});

describe("yv copies element text via hint callback", () => {
  const lastHintCallback = () => {
    const calls = ctx.hints.create.mock.calls;
    return calls.at(-1)[1] as (el: any) => void;
  };

  it("takes element[2].trim() when element[1] is not 0", () => {
    fire("yv");
    lastHintCallback()([{}, 1, "  trimmed text  "]);
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("trimmed text");
  });

  it("takes element[0].data.trim() when element[1] is 0", () => {
    fire("yv");
    lastHintCallback()([{ data: "  node data  " }, 0, ""]);
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("node data");
  });
});

describe("ymv accumulates multiple element texts", () => {
  const lastHintCallback = () => {
    const calls = ctx.hints.create.mock.calls;
    return calls.at(-1)[1] as (el: any) => void;
  };

  it("joins picked texts with newlines as more are selected", () => {
    fire("ymv");
    const cb = lastHintCallback();
    cb([{}, 1, "  first  "]);
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("first");
    cb([{ data: "  second  " }, 0, ""]);
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("first\nsecond");
  });
});

describe("<Ctrl-'> jumps to a VIMark in a new tab", () => {
  it("delegates to normal.jumpVIMark with the given mark", () => {
    registry.get("<Ctrl-'>")!.cb("a");
    expect(ctx.normal.jumpVIMark).toHaveBeenLastCalledWith("a");
  });
});

describe("yma accumulates multiple link URLs", () => {
  const lastHintCallback = () => {
    const calls = ctx.hints.create.mock.calls;
    return calls.at(-1)[1] as (el: any) => void;
  };

  it("joins collected hrefs with newlines as links are picked", () => {
    fire("yma");
    const cb = lastHintCallback();
    cb({ href: "https://one.example.com" });
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("https://one.example.com");
    cb({ href: "https://two.example.com" });
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith(
      "https://one.example.com\nhttps://two.example.com",
    );
  });
});

/** Jsdom does not implement innerText; patch each cell element so the table handlers read real text. */
function buildTable(data: string[][]): HTMLTableElement {
  const table = document.createElement("table");
  for (const rowData of data) {
    const tr = document.createElement("tr");
    for (const cellText of rowData) {
      const td = document.createElement("td");
      Object.defineProperty(td, "innerText", { get: () => cellText, configurable: true });
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  document.body.appendChild(table);
  return table;
}

describe("yc copies a table column", () => {
  afterEach(() => document.body.replaceChildren());

  it("writes newline-joined cell text for the selected column header", () => {
    const table = buildTable([
      ["Name", "Age"],
      ["Alice", "30"],
      ["Bob", "25"],
    ]);
    fire("yc");
    const calls = ctx.hints.create.mock.calls;
    const cb = calls.at(-1)[1] as (el: any) => void;
    const header = table.rows[0]!.cells[0]!;
    cb(header);
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("Name\nAlice\nBob");
  });
});

describe("ymc copies multiple columns of a table", () => {
  afterEach(() => document.body.replaceChildren());

  it("merges columns with tabs when a second header is picked", () => {
    const table = buildTable([
      ["Name", "Age"],
      ["Alice", "30"],
      ["Bob", "25"],
    ]);
    fire("ymc");
    const calls = ctx.hints.create.mock.calls;
    const cb = calls.at(-1)[1] as (el: any) => void;
    cb(table.rows[0]!.cells[0]!);
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("Name\nAlice\nBob");
    cb(table.rows[0]!.cells[1]!);
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("Name\tAge\nAlice\t30\nBob\t25");
  });

  it("leaves missing cells empty when the picked columns differ in length", () => {
    const heads = [[["a"]], [["b"]], [["x"], ["y"]]].map(
      (rows) => buildTable(rows).rows[0]!.cells[0]!,
    );
    fire("ymc");
    const pick = ctx.hints.create.mock.calls.at(-1)[1] as (el: any) => void;
    heads.forEach((head) => pick(head));
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("a\tb\tx\n\t\ty");
  });
});

describe(";pp pastes HTML via clipboard callback", () => {
  it("calls removeAttributes on html/body and setSanitizedContent on head/body", () => {
    let capturedCb: ((r: { data: string }) => void) | null = null;
    ctx.clipboard.read.mockImplementationOnce((cb: (r: { data: string }) => void) => {
      capturedCb = cb;
    });
    fire(";pp");
    capturedCb!({ data: "<p>hello</p>" });
    expect(seam.utils.removeAttributes).toHaveBeenCalledWith(document.documentElement);
    expect(seam.utils.removeAttributes).toHaveBeenCalledWith(document.body);
    expect(seam.utils.setSanitizedContent).toHaveBeenCalledWith(document.body, "<p>hello</p>");
    expect(seam.utils.setSanitizedContent).toHaveBeenCalledWith(
      document.head,
      expect.stringMatching(/updated by Surfingkeys/),
    );
  });
});

describe("yj response writes JSON settings to clipboard", () => {
  it("passes response.settings through JSON.stringify with regExpReplacer and writes to clipboard", async () => {
    seam.request.mockResolvedValueOnce({ settings: { foo: "bar" } });
    seam.utils.regExpReplacer.mockImplementation((_k: string, v: unknown) => v);
    fire("yj");
    await flush();
    const written = ctx.clipboard.write.mock.calls.at(-1)![0] as string;
    expect(written).toContain('"foo"');
    expect(written).toContain('"bar"');
    expect(seam.utils.regExpReplacer).toHaveBeenCalled();
  });
});

describe(";pj restores settings from clipboard", () => {
  it("parses clipboard JSON and sends updateSettings", () => {
    let capturedCb: ((r: { data: string }) => void) | null = null;
    ctx.clipboard.read.mockImplementationOnce((cb: (r: { data: string }) => void) => {
      capturedCb = cb;
    });
    fire(";pj");
    capturedCb!({ data: '{"theme":"dark"}' });
    expect(seam.notify).toHaveBeenLastCalledWith("updateSettings", {
      settings: { theme: "dark" },
    });
  });

  it("shows a banner and does not update settings when the clipboard data is invalid", () => {
    let capturedCb: ((r: { data: string }) => void) | null = null;
    ctx.clipboard.read.mockImplementationOnce((cb: (r: { data: string }) => void) => {
      capturedCb = cb;
    });
    fire(";pj");
    seam.notify.mockClear();
    capturedCb!({ data: "not valid json" });
    expect(seam.utils.showBanner).toHaveBeenCalled();
    expect(seam.notify).not.toHaveBeenCalled();
  });
});

describe("yY writes tab URLs to clipboard", () => {
  it("joins tab URLs with newlines", async () => {
    seam.request.mockResolvedValueOnce({
      tabs: [{ url: "https://a.com" }, { url: "https://b.com" }],
    });
    fire("yY");
    await flush();
    expect(seam.request).toHaveBeenLastCalledWith("getTabs");
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("https://a.com\nhttps://b.com");
  });

  it("reports the failure once and writes nothing when the request rejects", async () => {
    const failure = { kind: "chrome-runtime", op: "sendMessage:getTabs", cause: "gone" };
    seam.request.mockRejectedValueOnce(failure);
    fire("yY");
    await flush();
    expect(seam.reportError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(ctx.clipboard.write).not.toHaveBeenCalled();
  });
});

describe("yQ response writes query history to clipboard", () => {
  it("joins OmniQueryHistory entries with newlines", async () => {
    seam.request.mockResolvedValueOnce({ settings: { OmniQueryHistory: ["query1", "query2"] } });
    fire("yQ");
    await flush();
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("query1\nquery2");
  });

  it("shows a banner and leaves the clipboard alone when there is no history", async () => {
    seam.request.mockResolvedValueOnce({ settings: {} });
    fire("yQ");
    await flush();
    expect(seam.utils.showBanner).toHaveBeenCalledWith("No query history of OmniQuery.");
    expect(ctx.clipboard.write).not.toHaveBeenCalled();
  });
});

describe("gp response focuses the playing tab", () => {
  it("sends focusTab when an audible tab is present", async () => {
    seam.request.mockResolvedValueOnce({ tabs: [{ windowId: 1, id: 42 }] });
    fire("gp");
    await flush();
    expect(seam.notify).toHaveBeenLastCalledWith("focusTab", { windowId: 1, tabId: 42 });
  });

  it("does not call focusTab when no audible tab is present", async () => {
    seam.request.mockResolvedValueOnce({ tabs: [] });
    fire("gp");
    const callsBefore = seam.notify.mock.calls.length;
    await flush();
    expect(seam.notify.mock.calls.length).toBe(callsBefore);
  });
});

describe("yd response writes download URLs to clipboard", () => {
  it("joins in-progress download URLs with commas", async () => {
    seam.request.mockResolvedValueOnce({
      downloads: [{ url: "https://file1.zip" }, { url: "https://file2.zip" }],
    });
    fire("yd");
    await flush();
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("https://file1.zip,https://file2.zip");
  });
});

describe(";yh response writes history URLs to clipboard", () => {
  it("joins history URLs with newlines", async () => {
    seam.request.mockResolvedValueOnce({
      history: [{ url: "https://visited.com" }, { url: "https://other.com" }],
    });
    fire(";yh");
    await flush();
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("https://visited.com\nhttps://other.com");
  });
});

describe(";ph puts histories from clipboard", () => {
  it("splits clipboard text by newline and sends addHistories", () => {
    let capturedCb: ((r: { data: string }) => void) | null = null;
    ctx.clipboard.read.mockImplementationOnce((cb: (r: { data: string }) => void) => {
      capturedCb = cb;
    });
    fire(";ph");
    capturedCb!({ data: "https://a.com\nhttps://b.com" });
    expect(seam.notify).toHaveBeenLastCalledWith("addHistories", {
      history: ["https://a.com", "https://b.com"],
    });
  });
});

describe(";di downloads an image via hint callback", () => {
  it("sends a download notify message with the element src", () => {
    fire(";di");
    const calls = ctx.hints.create.mock.calls;
    const cb = calls.at(-1)[1] as (el: any) => void;
    cb({ src: "https://example.com/image.png" });
    expect(seam.notify).toHaveBeenLastCalledWith("download", {
      url: "https://example.com/image.png",
    });
  });
});

describe("yp copies POST form data", () => {
  afterEach(() => document.body.replaceChildren());

  it("serializes form fields as URL-encoded strings keyed by method::action", () => {
    const form = document.createElement("form");
    form.method = "post";
    form.action = "https://example.com/submit";
    const input = document.createElement("input");
    input.name = "field";
    input.value = "value";
    form.appendChild(input);
    document.body.appendChild(form);

    fire("yp");

    const written = ctx.clipboard.write.mock.calls.at(-1)![0];
    const parsed = JSON.parse(written) as Array<Record<string, string>>;
    const entry = parsed[0]!;
    const key = Object.keys(entry)[0]!;
    expect(key).toContain("post::");
    expect(entry[key]).toContain("field=value");
  });

  it.each([
    ["yf", "post::/post"],
    ["yp", "post::http://localhost:3000/post"],
  ])(
    "%s keys a form by its own action and method when controls share those names",
    (key, expected) => {
      document.body.innerHTML = `<form action="/post" method="post"><input name="action"><input name="method"></form>`;
      const form = document.querySelector("form")!;
      // jsdom lacks the [LegacyOverrideBuiltIns] named properties a browser gives a form.
      for (const name of ["action", "method"]) {
        Object.defineProperty(form, name, { value: form.elements.namedItem(name) });
      }

      fire(key);

      const written = JSON.parse(ctx.clipboard.write.mock.calls.at(-1)![0]);
      expect(Object.keys(Array.isArray(written) ? written[0] : written)).toEqual([expected]);
    },
  );
});

describe("ab bookmarks the current page", () => {
  it("opens AddBookmark omnibar with current URL and title", () => {
    document.title = "My Page";
    fire("ab");
    expect(ctx.front.openOmnibar).toHaveBeenLastCalledWith({
      type: "AddBookmark",
      extra: { url: window.location.href, title: "My Page" },
    });
  });
});

describe(";w focuses the top window", () => {
  it("calls top.focus()", () => {
    // In jsdom top === window, so top.focus() is observable as window.focus().
    const spy = vi.spyOn(window, "focus").mockImplementation(() => {});
    fire(";w");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("cc opens selected text or clipboard URL in a new tab", () => {
  it("opens the selected text as a URL when selection is non-empty", () => {
    const sel = { toString: () => "https://selected.example.com" };
    vi.spyOn(window, "getSelection").mockReturnValue(sel as unknown as Selection);
    fire("cc");
    expect(seam.tabOpenLink).toHaveBeenLastCalledWith("https://selected.example.com");
    vi.restoreAllMocks();
  });

  it("reads from clipboard and opens the URL when selection is empty", () => {
    const sel = { toString: () => "" };
    vi.spyOn(window, "getSelection").mockReturnValue(sel as unknown as Selection);
    let capturedCb: ((r: { data: string }) => void) | null = null;
    ctx.clipboard.read.mockImplementationOnce((cb: (r: { data: string }) => void) => {
      capturedCb = cb;
    });
    fire("cc");
    capturedCb!({ data: "https://clipboard.example.com" });
    expect(seam.tabOpenLink).toHaveBeenLastCalledWith("https://clipboard.example.com");
    vi.restoreAllMocks();
  });
});

describe("cq queries word under cursor via hint callback", () => {
  it("calls front.performInlineQuery with the trimmed word", () => {
    fire("cq");
    const calls = ctx.hints.create.mock.calls;
    const cb = calls.at(-1)[1] as (el: any) => void;
    // The hint element is a [textNode, offset, textFragment] tuple.
    cb([{}, 0, "  hello  "]);
    expect(ctx.front.performInlineQuery).toHaveBeenCalledWith(
      "hello",
      expect.objectContaining({ top: 0, left: 0 }),
      expect.any(Function),
    );
  });

  it("the showBubble callback dispatches a front event", () => {
    fire("cq");
    const calls = ctx.hints.create.mock.calls;
    const cb = calls.at(-1)[1] as (el: any) => void;
    cb([{}, 0, "hello"]);
    const queryCallback = ctx.front.performInlineQuery.mock.calls.at(-1)![2] as (
      pos: unknown,
      result: unknown,
    ) => void;
    queryCallback({ x: 0 }, "translation result");
    expect(seam.dispatchSKEvent).toHaveBeenLastCalledWith("front", [
      "showBubble",
      { x: 0 },
      "translation result",
      false,
    ]);
  });
});

describe("vmapkey q translates word under cursor in visual mode", () => {
  it("calls visual.getCursorPixelPos and front.performInlineQuery", () => {
    const vmapBinding = allRegs.find((r) => r.keys === "q" && r.mode === "visual");
    expect(vmapBinding).toBeDefined();
    ctx.visual.getCursorPixelPos.mockReturnValueOnce({ top: 5, left: 10, height: 20, width: 80 });
    seam.getWordUnderCursor.mockReturnValueOnce("cursor-word");
    vmapBinding!.cb();
    expect(ctx.front.performInlineQuery).toHaveBeenCalledWith(
      "cursor-word",
      expect.objectContaining({ top: 5, left: 10 }),
      expect.any(Function),
    );
  });

  it("the vmapkey q showBubble callback dispatches with isVisual=true", () => {
    const vmapBinding = allRegs.find((r) => r.keys === "q" && r.mode === "visual");
    ctx.visual.getCursorPixelPos.mockReturnValueOnce({ top: 0, left: 0, height: 0, width: 0 });
    vmapBinding!.cb();
    const queryCallback = ctx.front.performInlineQuery.mock.calls.at(-1)![2] as (
      pos: unknown,
      result: unknown,
    ) => void;
    queryCallback({ x: 1 }, "translation");
    expect(seam.dispatchSKEvent).toHaveBeenLastCalledWith("front", [
      "showBubble",
      { x: 1 },
      "translation",
      true,
    ]);
  });
});

describe("getFormData branches via yf and yp", () => {
  afterEach(() => document.body.replaceChildren());

  it("yf: duplicate key with string value merges into an array", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/submit";
    for (const val of ["alpha", "beta"]) {
      const input = document.createElement("input");
      input.name = "tags";
      input.value = val;
      form.appendChild(input);
    }
    document.body.appendChild(form);
    fire("yf");
    const written = ctx.clipboard.write.mock.calls.at(-1)![0] as string;
    const parsed = JSON.parse(written) as Record<string, Record<string, unknown>>;
    const key = Object.keys(parsed)[0]!;
    const tagsValue = (parsed[key] as any).tags;
    expect(Array.isArray(tagsValue)).toBe(true);
    expect(tagsValue).toContain("alpha");
    expect(tagsValue).toContain("beta");
  });

  it("yf: duplicate key when value is already an array appends to it", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/arr";
    for (const val of ["x", "y", "z"]) {
      const input = document.createElement("input");
      input.name = "multi";
      input.value = val;
      form.appendChild(input);
    }
    document.body.appendChild(form);
    fire("yf");
    const written = ctx.clipboard.write.mock.calls.at(-1)![0] as string;
    const parsed = JSON.parse(written) as Record<string, Record<string, unknown>>;
    const key = Object.keys(parsed)[0]!;
    const multiValue = (parsed[key] as any).multi;
    expect(Array.isArray(multiValue)).toBe(true);
    expect(multiValue).toHaveLength(3);
  });

  it("yf: duplicate key with empty value is skipped (else branch not taken)", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/skip";
    const input1 = document.createElement("input");
    input1.name = "field";
    input1.value = "filled";
    const input2 = document.createElement("input");
    input2.name = "field";
    input2.value = "";
    form.appendChild(input1);
    form.appendChild(input2);
    document.body.appendChild(form);
    fire("yf");
    const written = ctx.clipboard.write.mock.calls.at(-1)![0] as string;
    const parsed = JSON.parse(written) as Record<string, Record<string, unknown>>;
    const key = Object.keys(parsed)[0]!;
    expect((parsed[key] as any).field).toBe("filled");
  });
});

describe(";pf fills form from clipboard", () => {
  afterEach(() => document.body.replaceChildren());

  it("sets a string field value in the form", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/submit";
    const input = document.createElement("input");
    input.name = "username";
    input.type = "text";
    input.value = "";
    form.appendChild(input);
    document.body.appendChild(form);

    const formKey = "get::/submit";
    const clipData = JSON.stringify({ [formKey]: { username: "alice" } });

    let capturedFormCb: ((el: HTMLFormElement) => void) | null = null;
    ctx.hints.create.mockImplementationOnce((_sel: any, cb: any) => {
      capturedFormCb = cb;
      return Promise.resolve(1);
    });
    fire(";pf");
    let clipCb: ((r: { data: string }) => void) | null = null;
    ctx.clipboard.read.mockImplementationOnce((cb: (r: { data: string }) => void) => {
      clipCb = cb;
    });
    capturedFormCb!(form);
    clipCb!({ data: clipData });

    expect(input.value).toBe("alice");
  });

  it("shows banner when no form data matches the key", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/other";
    document.body.appendChild(form);

    const clipData = JSON.stringify({ "get::/different": { field: "val" } });

    let capturedFormCb: ((el: HTMLFormElement) => void) | null = null;
    ctx.hints.create.mockImplementationOnce((_sel: any, cb: any) => {
      capturedFormCb = cb;
      return Promise.resolve(1);
    });
    fire(";pf");
    let clipCb: ((r: { data: string }) => void) | null = null;
    ctx.clipboard.read.mockImplementationOnce((cb: (r: { data: string }) => void) => {
      clipCb = cb;
    });
    capturedFormCb!(form);
    clipCb!({ data: clipData });

    expect(seam.utils.showBanner).toHaveBeenCalledWith(
      "No form data found for your selection from clipboard.",
    );
  });

  it("shows the no-data banner when clipboard JSON is malformed", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/malformed";
    document.body.appendChild(form);

    let capturedFormCb: ((el: HTMLFormElement) => void) | null = null;
    ctx.hints.create.mockImplementationOnce((_sel: any, cb: any) => {
      capturedFormCb = cb;
      return Promise.resolve(1);
    });
    fire(";pf");
    let clipCb: ((r: { data: string }) => void) | null = null;
    ctx.clipboard.read.mockImplementationOnce((cb: (r: { data: string }) => void) => {
      clipCb = cb;
    });
    capturedFormCb!(form);
    clipCb!({ data: "not json" });

    expect(seam.utils.showBanner).toHaveBeenCalledWith(
      "No form data found for your selection from clipboard.",
    );
  });

  it("sets a radio input checked state from clipboard data", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/radio";
    const radio1 = document.createElement("input");
    radio1.type = "radio";
    radio1.name = "choice";
    radio1.value = "a";
    const radio2 = document.createElement("input");
    radio2.type = "radio";
    radio2.name = "choice";
    radio2.value = "b";
    form.appendChild(radio1);
    form.appendChild(radio2);
    document.body.appendChild(form);

    const formKey = "get::/radio";
    const clipData = JSON.stringify({ [formKey]: { choice: "b" } });

    let capturedFormCb: ((el: HTMLFormElement) => void) | null = null;
    ctx.hints.create.mockImplementationOnce((_sel: any, cb: any) => {
      capturedFormCb = cb;
      return Promise.resolve(1);
    });
    fire(";pf");
    let clipCb: ((r: { data: string }) => void) | null = null;
    ctx.clipboard.read.mockImplementationOnce((cb: (r: { data: string }) => void) => {
      clipCb = cb;
    });
    capturedFormCb!(form);
    clipCb!({ data: clipData });

    expect(radio2.checked).toBe(true);
  });

  it("sets multiple checkboxes from an array value in clipboard data", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/checks";
    const cb1 = document.createElement("input");
    cb1.type = "checkbox";
    cb1.name = "opts";
    cb1.value = "x";
    const cb2 = document.createElement("input");
    cb2.type = "checkbox";
    cb2.name = "opts";
    cb2.value = "y";
    form.appendChild(cb1);
    form.appendChild(cb2);
    document.body.appendChild(form);

    const formKey = "get::/checks";
    const clipData = JSON.stringify({ [formKey]: { opts: ["x", "y"] } });

    let capturedFormCb: ((el: HTMLFormElement) => void) | null = null;
    ctx.hints.create.mockImplementationOnce((_sel: any, cb: any) => {
      capturedFormCb = cb;
      return Promise.resolve(1);
    });
    fire(";pf");
    let clipCbFn: ((r: { data: string }) => void) | null = null;
    ctx.clipboard.read.mockImplementationOnce((cb: (r: { data: string }) => void) => {
      clipCbFn = cb;
    });
    capturedFormCb!(form);
    clipCbFn!({ data: clipData });

    expect(cb1.checked).toBe(true);
    expect(cb2.checked).toBe(true);
  });
});

describe("search alias suggestion parsers", () => {
  const getParser = (alias: string) => {
    const call = api.addSearchAlias.mock.calls.find((c: unknown[]) => c[0] === alias);
    return call![2].parseSuggestion as (response: { text: string }) => unknown;
  };

  it("duckduckgo parser returns phrase from each result", () => {
    const parse = getParser("d");
    expect(parse({ text: JSON.stringify([{ phrase: "alpha" }, { phrase: "beta" }]) })).toEqual([
      "alpha",
      "beta",
    ]);
  });

  it("baidu parser extracts the suggestion array from the response text", () => {
    const parse = getParser("b");
    expect(parse({ text: ',s:["foo","bar"]}' })).toEqual(["foo", "bar"]);
  });

  it("baidu parser returns empty array when no match", () => {
    const parse = getParser("b");
    expect(parse({ text: "no match here" })).toEqual([]);
  });

  it("wikipedia parser returns the completions array at index 1", () => {
    const parse = getParser("e");
    expect(parse({ text: JSON.stringify([null, ["TypeScript", "Telnet"]]) })).toEqual([
      "TypeScript",
      "Telnet",
    ]);
  });

  it("bing parser returns completions from index 1", () => {
    const parse = getParser("w");
    expect(parse({ text: JSON.stringify([null, ["bing1", "bing2"]]) })).toEqual(["bing1", "bing2"]);
  });

  it("github parser maps items to title/url objects", () => {
    const parse = getParser("h");
    const items = [
      { description: "A lib", html_url: "https://github.com/a/lib" },
      { description: "B tool", html_url: "https://github.com/b/tool" },
    ];
    expect(parse({ text: JSON.stringify({ items }) })).toEqual([
      { title: "A lib", url: "https://github.com/a/lib" },
      { title: "B tool", url: "https://github.com/b/tool" },
    ]);
  });

  it("github parser returns empty array when items is null", () => {
    const parse = getParser("h");
    expect(parse({ text: JSON.stringify({ items: null }) })).toEqual([]);
  });

  it("youtube parser extracts suggestion strings from the JSONP payload", () => {
    const parse = getParser("y");
    const inner = [null, [["suggestion1"], ["suggestion2"]]];
    const text = "callback(" + JSON.stringify(inner) + ")";
    expect(parse({ text })).toEqual(["suggestion1", "suggestion2"]);
  });

  it("returns no suggestions when the response is malformed JSON", () => {
    for (const alias of ["g", "d", "e", "w", "h", "y"]) {
      expect(getParser(alias)({ text: "not json" })).toEqual([]);
    }
  });

  it("returns no suggestions when the response shape is unexpected", () => {
    expect(getParser("g")({ text: JSON.stringify({ unexpected: true }) })).toEqual([]);
    expect(getParser("d")({ text: JSON.stringify([{ no: "phrase" }]) })).toEqual([]);
    expect(getParser("h")({ text: JSON.stringify({ items: [{ description: "d" }] }) })).toEqual([]);
  });
});

describe("w switches frames", () => {
  it("dispatches ensureFrontEnd and calls hints.create for iframes", () => {
    fire("w");
    expect(seam.dispatchSKEvent).toHaveBeenCalledWith("ensureFrontEnd");
    expect(ctx.hints.create).toHaveBeenLastCalledWith("iframe", expect.any(Function));
  });

  it("rotates frame when hints.create resolves with 0 total hints", async () => {
    ctx.hints.create.mockResolvedValueOnce(0);
    fire("w");
    await Promise.resolve();
    expect(ctx.normal.rotateFrame).toHaveBeenCalled();
  });

  it("does not rotate frame when at least one iframe hint was shown", async () => {
    ctx.hints.create.mockResolvedValueOnce(1);
    fire("w");
    await Promise.resolve();
    expect(ctx.normal.rotateFrame).not.toHaveBeenCalled();
  });
});

describe("<Ctrl-h> mouse-over hint callback falls back to dispatchMouseClick", () => {
  it("calls hints.dispatchMouseClick when chrome.surfingkeys is absent", () => {
    fire("<Ctrl-h>");
    const calls = ctx.hints.create.mock.calls;
    const cb = calls.at(-1)[1] as (el: any) => void;
    const fakeEl = { getClientRects: () => [{ x: 0, y: 0, width: 10, height: 10 }] };
    cb(fakeEl);
    expect(ctx.hints.dispatchMouseClick).toHaveBeenLastCalledWith(fakeEl);
  });
});

describe(";t translates selected text or current page", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    history.replaceState(null, "", "/");
  });

  it("calls chrome.surfingkeys.translateCurrentPage when chrome.surfingkeys is present", () => {
    const translateCurrentPage = vi.fn();
    (globalThis as any).chrome = { surfingkeys: { translateCurrentPage } };
    fire(";t");
    expect(translateCurrentPage).toHaveBeenCalled();
  });

  it("calls searchSelectedWith when selection is non-empty and chrome.surfingkeys is absent", () => {
    (globalThis as any).chrome = {};
    const sel = { toString: () => "some text" };
    vi.spyOn(window, "getSelection").mockReturnValue(sel as unknown as Selection);
    fire(";t");
    expect(api.searchSelectedWith).toHaveBeenCalledWith(
      "https://translate.google.com/?hl=en#auto/en/",
    );
  });

  it("opens translate URL for the current page when selection is empty and chrome.surfingkeys is absent", () => {
    (globalThis as any).chrome = {};
    const sel = { toString: () => "" };
    vi.spyOn(window, "getSelection").mockReturnValue(sel as unknown as Selection);
    fire(";t");
    expect(seam.tabOpenLink).toHaveBeenCalledWith(
      expect.stringContaining("https://translate.google.com/translate"),
    );
  });

  it("passes the whole page URL when it has a query and a hash", () => {
    history.replaceState(null, "", "/?a=1&b=2#x");
    fire(";t");
    const opened = new URL(seam.tabOpenLink.mock.calls[0]![0]);
    expect(opened.searchParams.get("u")).toBe("http://localhost:3000/?a=1&b=2#x");
  });
});

describe("<Ctrl-h> mouse-over hint callback uses sendMouseEvent when chrome.surfingkeys is present", () => {
  it("calls chrome.surfingkeys.sendMouseEvent instead of dispatchMouseClick", () => {
    const sendMouseEvent = vi.fn();
    (globalThis as any).chrome = { surfingkeys: { sendMouseEvent } };
    fire("<Ctrl-h>");
    const calls = ctx.hints.create.mock.calls;
    const cb = calls.at(-1)[1] as (el: any) => void;
    const fakeEl = {
      getClientRects: () => [{ x: 10, y: 20, width: 100, height: 40 }],
    };
    cb(fakeEl);
    expect(sendMouseEvent).toHaveBeenCalledWith(2, 60, 40, 0);
    expect(ctx.hints.dispatchMouseClick).not.toHaveBeenCalled();
  });
});

describe("w switches frames when window !== top", () => {
  it("calls normal.rotateFrame directly when window is not the top frame", () => {
    // In jsdom, window === top, so we patch top to a different object.
    const originalTop = window.top;
    Object.defineProperty(window, "top", { value: {}, configurable: true });
    vi.clearAllMocks();
    applyDefaultMappings(api, createDefaultMappings(ctx, makeEnv(), api.searchSelectedWith));
    fire("w");
    expect(ctx.normal.rotateFrame).toHaveBeenCalled();
    expect(seam.dispatchSKEvent).toHaveBeenCalledWith("ensureFrontEnd");
    Object.defineProperty(window, "top", { value: originalTop, configurable: true });
  });
});

describe("gu navigates up URL path", () => {
  afterEach(() => vi.restoreAllMocks());

  it("does not mutate href when pathname is already root '/'", () => {
    let writtenHref: string | undefined;
    const locationStub = {
      pathname: "/",
      origin: "https://example.com",
      get href() {
        return "https://example.com/";
      },
      set href(value: string) {
        writtenHref = value;
      },
    };
    const locationSpy = vi
      .spyOn(window, "location", "get")
      .mockReturnValue(locationStub as unknown as Location);

    fire("gu");

    expect(writtenHref).toBe("https://example.com/");
    locationSpy.mockRestore();
  });
});

describe("keys that take the typed count", () => {
  it("are those whose single run covers it", () => {
    const { nmap } = createDefaultMappings(ctx, makeEnv(), api.searchSelectedWith);

    expect(
      Object.entries(nmap)
        .filter(([, def]) => def.options?.takesCount)
        .map(([keys]) => keys)
        .toSorted(),
    ).toEqual(["<<", ">>", "T", "gu", "zi", "zo", "zr"]);
  });
});

describe("gu with multiple repeats", () => {
  afterEach(() => vi.restoreAllMocks());

  it("walks up multiple path segments when repeatCount.value > 1", () => {
    // jsdom's default pathname is "/", which gu treats as already at the root.
    vi.spyOn(window, "location", "get").mockReturnValue({
      ...window.location,
      pathname: "/a/b/c",
      origin: "https://example.com",
      href: "https://example.com/a/b/c",
    } as unknown as Location);

    repeatCount.value = 3;
    fire("gu");
    expect(repeatCount.value).toBe(1);
  });
});

describe("gu goes up one path segment", () => {
  // jsdom does not navigate on `location.href = ...`, so the computed URL is
  // observable only by intercepting the setter.
  function withInterceptedHref(path: string, run: () => void): string | undefined {
    const real = window.location;
    window.history.replaceState(null, "", path);
    let assigned: string | undefined;
    const proxy = {
      get href() {
        return real.href;
      },
      set href(v: string) {
        assigned = v;
      },
      get pathname() {
        return real.pathname;
      },
      get origin() {
        return real.origin;
      },
    };
    Object.defineProperty(window, "location", { value: proxy, configurable: true });
    try {
      run();
    } finally {
      Object.defineProperty(window, "location", { value: real, configurable: true });
    }
    return assigned;
  }

  it("strips a trailing slash before dropping the last segment", () => {
    const assigned = withInterceptedHref("/a/b/c/", () => fire("gu"));
    expect(assigned).toBe(window.location.origin + "/a/b");
  });

  it("drops the last segment when there is no trailing slash", () => {
    const assigned = withInterceptedHref("/a/b/c", () => fire("gu"));
    expect(assigned).toBe(window.location.origin + "/a/b");
  });

  it("breaks out and goes to the root when repeats exceed the path depth", () => {
    repeatCount.value = 5; // more levels than the path has
    const assigned = withInterceptedHref("/only/", () => fire("gu"));
    repeatCount.value = 1;
    expect(assigned).toBe(window.location.origin + "");
  });
});

describe(". repeat — non-Hints and empty sub-sequence arms", () => {
  const saved = seam.runtimeConf.lastKeys;
  afterEach(() => {
    seam.runtimeConf.lastKeys = saved;
    vi.useRealTimers();
  });

  it("ignores a recorded sub-sequence whose mode is not Hints", () => {
    vi.useFakeTimers();
    seam.runtimeConf.lastKeys = ["f", "Visual\tBA"];
    fire(".");
    expect(ctx.normal.feedkeys).toHaveBeenLastCalledWith("f");
    vi.advanceTimersByTime(300);
    expect(ctx.hints.feedkeys).not.toHaveBeenCalled();
  });

  it("does not feed any first key when lastKeys is empty", () => {
    seam.runtimeConf.lastKeys = [];
    fire(".");
    expect(ctx.normal.feedkeys).not.toHaveBeenCalled();
  });

  it("schedules no hints replay for a Hints entry that carries no key part", () => {
    vi.useFakeTimers();
    seam.runtimeConf.lastKeys = ["f", "Hints"];
    fire(".");
    vi.advanceTimersByTime(300);
    expect(ctx.hints.feedkeys).not.toHaveBeenCalled();
  });
});

describe("vmapkey q with no word under the cursor", () => {
  it("queries with an empty string when getWordUnderCursor returns null", () => {
    ctx.visual.getCursorPixelPos.mockReturnValueOnce({ top: 0, left: 0, height: 0, width: 0 });
    seam.getWordUnderCursor.mockReturnValueOnce(null);
    const vmapBinding = allRegs.find((r) => r.keys === "q" && r.mode === "visual");
    vmapBinding!.cb();
    expect(ctx.front.performInlineQuery).toHaveBeenLastCalledWith(
      "",
      expect.any(Object),
      expect.any(Function),
    );
  });
});

describe("yc / ymc table-column edge arms", () => {
  afterEach(() => document.body.replaceChildren());

  const lastHintCallback = () => {
    const calls = ctx.hints.create.mock.calls;
    return calls.at(-1)[1] as (el: any) => void;
  };

  it("yc offers no column heads when a table has no row", () => {
    const table = document.createElement("table");
    document.body.appendChild(table);
    fire("yc");
    expect(ctx.hints.create).toHaveBeenLastCalledWith([], expect.any(Function));
  });

  it("yc yields empty cells for rows shorter than the picked column", () => {
    const table = document.createElement("table");
    const head = document.createElement("tr");
    for (const t of ["A", "B"]) {
      const td = document.createElement("td");
      Object.defineProperty(td, "innerText", { get: () => t, configurable: true });
      head.appendChild(td);
    }
    const shortRow = document.createElement("tr");
    const onlyCell = document.createElement("td");
    Object.defineProperty(onlyCell, "innerText", { get: () => "x", configurable: true });
    shortRow.appendChild(onlyCell);
    table.append(head, shortRow);
    document.body.appendChild(table);

    fire("yc");
    lastHintCallback()(head.cells[1]!);
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("B\n");
  });

  it("ymc yields empty cells for rows shorter than the picked column", () => {
    const table = document.createElement("table");
    const head = document.createElement("tr");
    for (const t of ["A", "B"]) {
      const td = document.createElement("td");
      Object.defineProperty(td, "innerText", { get: () => t, configurable: true });
      head.appendChild(td);
    }
    const shortRow = document.createElement("tr");
    const onlyCell = document.createElement("td");
    Object.defineProperty(onlyCell, "innerText", { get: () => "x", configurable: true });
    shortRow.appendChild(onlyCell);
    table.append(head, shortRow);
    document.body.appendChild(table);

    fire("ymc");
    lastHintCallback()(head.cells[1]!);
    expect(ctx.clipboard.write).toHaveBeenLastCalledWith("B\n");
  });
});

describe("getFormData duplicate key where the first value is empty", () => {
  afterEach(() => document.body.replaceChildren());

  it("yf: does not keep the empty first value when a later same-name value is non-empty", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/firstempty";
    const empty = document.createElement("input");
    empty.name = "field";
    empty.value = "";
    const filled = document.createElement("input");
    filled.name = "field";
    filled.value = "later";
    form.append(empty, filled);
    document.body.appendChild(form);

    fire("yf");
    const written = ctx.clipboard.write.mock.calls.at(-1)![0] as string;
    const parsed = JSON.parse(written) as Record<string, Record<string, unknown>>;
    const key = Object.keys(parsed)[0]!;
    expect((parsed[key] as any).field).toEqual(["later"]);
  });
});

describe(";pf fill-form skip arms", () => {
  afterEach(() => document.body.replaceChildren());

  function runFill(form: HTMLFormElement, data: unknown): void {
    let formCb: ((el: HTMLFormElement) => void) | null = null;
    ctx.hints.create.mockImplementationOnce((_sel: any, cb: any) => {
      formCb = cb;
      return Promise.resolve(1);
    });
    fire(";pf");
    let clipCb: ((r: { data: string }) => void) | null = null;
    ctx.clipboard.read.mockImplementationOnce((cb: (r: { data: string }) => void) => {
      clipCb = cb;
    });
    formCb!(form);
    clipCb!({ data: JSON.stringify(data) });
  }

  it("does not write to a hidden input even when matching data exists", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/hidden";
    const hidden = document.createElement("input");
    hidden.type = "hidden";
    hidden.name = "token";
    hidden.value = "orig";
    form.appendChild(hidden);
    document.body.appendChild(form);

    runFill(form, { "get::/hidden": { token: "new" } });
    expect(hidden.value).toBe("orig");
  });

  it("leaves radios unchanged when no option matches the stored value", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/nomatch";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "choice";
    radio.value = "a";
    form.appendChild(radio);
    document.body.appendChild(form);

    runFill(form, { "get::/nomatch": { choice: "z" } });
    expect(radio.checked).toBe(false);
  });

  it("leaves checkboxes unchecked when an array value matches no option", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/cbnomatch";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.name = "opts";
    cb.value = "x";
    form.appendChild(cb);
    document.body.appendChild(form);

    runFill(form, { "get::/cbnomatch": { opts: ["zzz"] } });
    expect(cb.checked).toBe(false);
  });

  it("checks only the saved checkbox of a group and keeps every value", () => {
    document.body.innerHTML = `<form action="/group"><input type="checkbox" name="o" value="a" checked><input type="checkbox" name="o" value="b"><input type="checkbox" name="o" value="c"></form>`;
    const form = document.querySelector("form")!;

    runFill(form, { "get::/group": { o: "b" } });

    expect([...form.querySelectorAll("input")].map((box) => [box.value, box.checked])).toEqual([
      ["a", false],
      ["b", true],
      ["c", false],
    ]);
  });

  it("ignores a non-string, non-array value (e.g. a number)", () => {
    const form = document.createElement("form");
    form.method = "get";
    form.action = "https://example.com/number";
    const text = document.createElement("input");
    text.type = "text";
    text.name = "count";
    text.value = "orig";
    form.appendChild(text);
    document.body.appendChild(form);

    runFill(form, { "get::/number": { count: 42 } });
    expect(text.value).toBe("orig");
  });
});

describe("Firefox-only mappings", () => {
  afterEach(() => {
    seam.getBrowserName.mockReturnValue("Chrome");
  });

  it("binds 'on' to open about:blank when the browser is Firefox", () => {
    seam.getBrowserName.mockReturnValue("Firefox");
    const firefoxRegistry = new Map<string, Registration>();
    const ffApi = {
      ...api,
      mapkey: (keys: string, cb: any, options: any) =>
        firefoxRegistry.set(keys, { mode: "normal", annotation: options?.annotation, cb, options }),
    };
    applyDefaultMappings(
      ffApi as any,
      createDefaultMappings(ctx, makeEnv(), api.searchSelectedWith),
    );
    firefoxRegistry.get("on")!.cb();
    expect(seam.tabOpenLink).toHaveBeenLastCalledWith("about:blank");
  });

  it("binds neither the Firefox nor the Chrome 'on' mapping for another browser", () => {
    seam.getBrowserName.mockReturnValue("Safari");
    const otherRegistry = new Map<string, Registration>();
    const otherApi = {
      ...api,
      mapkey: (keys: string, cb: any, options: any) =>
        otherRegistry.set(keys, { mode: "normal", annotation: options?.annotation, cb, options }),
    };
    applyDefaultMappings(
      otherApi as any,
      createDefaultMappings(ctx, makeEnv(), api.searchSelectedWith),
    );
    expect(otherRegistry.has("on")).toBe(false);
  });
});

describe("yg captures the visible tab", () => {
  afterEach(() => vi.useRealTimers());

  it("toggles status off then sends captureVisibleTab after 500ms", () => {
    vi.useFakeTimers();
    fire("yg");
    expect(ctx.front.toggleStatus).toHaveBeenLastCalledWith(false);
    vi.advanceTimersByTime(500);
    expect(seam.request).toHaveBeenLastCalledWith("captureVisibleTab");
  });

  it("the captureVisibleTab response toggles status back on and shows the image", async () => {
    vi.useFakeTimers();
    seam.request.mockResolvedValueOnce({ dataUrl: "data:image/png;base64,abc" });
    fire("yg");
    await vi.advanceTimersByTimeAsync(500);
    expect(ctx.front.toggleStatus).toHaveBeenLastCalledWith(true);
    expect(seam.utils.showPopup).toHaveBeenLastCalledWith(
      expect.stringContaining("data:image/png;base64,abc"),
    );
  });
});

describe("createDefaultMappings returns data keyed by mode then key", () => {
  it("exposes nmap/vmap/imap buckets with annotation and code per key", () => {
    const defaults = createDefaultMappings(ctx, makeEnv(), api.searchSelectedWith);

    expect(Object.keys(defaults)).toEqual(["nmap", "vmap", "imap"]);
    expect(defaults.nmap["T"]).toMatchObject({ group: "tabs", annotation: "Choose a tab" });
    expect(typeof defaults.nmap["T"].code).toBe("function");
    expect(defaults.vmap["<Ctrl-u>"]).toMatchObject({
      group: "visualMode",
      annotation: "Backward 20 lines",
    });
    expect(defaults.imap["<Ctrl-'>"]).toMatchObject({
      group: "insertMode",
      annotation: "Toggle quotes in an input element",
    });
  });

  it("carries per-mapping options such as repeatIgnore", () => {
    const defaults = createDefaultMappings(ctx, makeEnv(), api.searchSelectedWith);

    expect(defaults.nmap["f"].options).toEqual({ repeatIgnore: true });
    expect(defaults.nmap["x"].options).toBeUndefined();
  });

  it("lets a caller reuse one key's default action for another key (bind f to p's action)", () => {
    const defaults = createDefaultMappings(ctx, makeEnv(), api.searchSelectedWith);
    const source = defaults.nmap["f"];

    api.mapkey("p", source.code, { annotation: source.annotation, ...source.options });

    const rebound = registry.get("p");
    expect(rebound).toBeDefined();
    expect(rebound!.annotation).toBe(source.annotation);
    rebound!.cb();
    expect(ctx.hints.create).toHaveBeenCalled();
  });
});
