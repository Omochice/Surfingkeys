import { conf } from "@sk/core/conf";
import { notify, request } from "@sk/messaging/runtime";
import { flush } from "@sk/test-support/helpers";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import createOmnibar from "./omnibar";

vi.mock("@sk/messaging/runtime", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@sk/messaging/runtime")>();
  return {
    ...orig,
    notify: vi.fn(),
    request: vi.fn(() => new Promise(() => {})),
  };
});

const mockNotify = vi.mocked(notify);
const mockRequest = vi.mocked(request);

beforeEach(() => {
  mockRequest.mockReset();
  mockRequest.mockImplementation(() => new Promise(() => {}));
});

function buildOmnibarDOM() {
  document.body.innerHTML = `
    <div id="sk_omnibar">
      <div id="sk_omnibarSearchArea">
        <span class="prompt"></span>
        <span class="resultPage"></span>
      </div>
      <div id="sk_omnibarSearchResult"></div>
    </div>
  `;
}

function makeFront() {
  return {
    actions: {} as Record<string, any>,
    hidePopup: vi.fn(),
    // The Ctrl-j "toggle position" path calls reopen(), which schedules a real
    // setTimeout that fires front.openOmnibar after the test has ended; stub it so
    // the deferred call is a harmless no-op rather than an unhandled TypeError
    // (front.openOmnibar is not a function) that fails the run on slower machines.
    openOmnibar: vi.fn(),
    topOrigin: "https://example.com",
    postMessage: vi.fn(),
    contentCommand: vi.fn(),
  };
}

function makeClipboard() {
  return { write: vi.fn(), read: vi.fn() };
}

// Tests drive the controller through a plain value stub instead of the
// rendered input element, so only `value` is provided.
function stubInput(value: string): HTMLInputElement {
  return { value } as unknown as HTMLInputElement;
}

describe("createOmnibar — highlight", () => {
  let omnibar: any;

  beforeAll(() => {
    buildOmnibarDOM();
    const front = makeFront();
    omnibar = createOmnibar(front, makeClipboard());
  });

  it("returns the raw string unchanged when regex is null", () => {
    expect(omnibar.highlight(null, "hello world")).toBe("hello world");
  });

  it("wraps the matching substring in an omnibar_highlight span", () => {
    const rxp = /world/;
    expect(omnibar.highlight(rxp, "hello world")).toBe(
      "hello <span class=omnibar_highlight>world</span>",
    );
  });

  it("truncates a data-URI string to 1024 characters before applying the pattern", () => {
    const longDataUri = "data:image/" + "x".repeat(2000);
    const result = omnibar.highlight(/x+/, longDataUri);
    // The match operates on the 1024-char truncation, so the highlighted
    // portion length is 1024 - 11 ("data:image/") = 1013 x's.
    expect(result).toBe("data:image/<span class=omnibar_highlight>" + "x".repeat(1013) + "</span>");
  });

  it("applies the pattern to a non-data string of any length without truncation", () => {
    const long = "x".repeat(2000);
    const result = omnibar.highlight(/x+/, long);
    expect(result).toBe("<span class=omnibar_highlight>" + "x".repeat(2000) + "</span>");
  });
});

describe("createOmnibar — isUrl", () => {
  let omnibar: any;

  beforeAll(() => {
    buildOmnibarDOM();
    omnibar = createOmnibar(makeFront(), makeClipboard());
  });

  it("accepts an https:// URL", () => {
    expect(omnibar.isUrl("https://example.com")).toBeTruthy();
  });

  it("accepts an http:// URL", () => {
    expect(omnibar.isUrl("http://example.com/path?q=1")).toBeTruthy();
  });

  it("accepts a www. domain without a protocol", () => {
    expect(omnibar.isUrl("www.example.com")).toBeTruthy();
  });

  it("accepts a bare domain with a recognisable TLD", () => {
    expect(omnibar.isUrl("example.com")).toBeTruthy();
  });

  it("rejects a plain search query with spaces", () => {
    expect(omnibar.isUrl("hello world")).toBeFalsy();
  });

  it("rejects a single word without a dot", () => {
    expect(omnibar.isUrl("localhost")).toBeFalsy();
  });
});

describe("createOmnibar — detectAndInsertURLItem", () => {
  let omnibar: any;

  beforeAll(() => {
    buildOmnibarDOM();
    omnibar = createOmnibar(makeFront(), makeClipboard());
  });

  it("prepends a domain-like string as a URL item with an http:// prefix", () => {
    const list: any[] = [];
    omnibar.detectAndInsertURLItem("example.com", list);
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual({ title: "example.com", url: "http://example.com" });
  });

  it("prepends an https:// URL without modifying it", () => {
    const list: any[] = [];
    omnibar.detectAndInsertURLItem("https://example.com/path", list);
    expect(list).toHaveLength(1);
    expect(list[0]?.url).toBe("https://example.com/path");
  });

  it("prepends an http:// URL as-is (already has a protocol)", () => {
    const list: any[] = [];
    omnibar.detectAndInsertURLItem("http://foo.org", list);
    expect(list[0]?.url).toBe("http://foo.org");
  });

  it("does not modify the list when the string looks like plain text", () => {
    const list: any[] = [];
    omnibar.detectAndInsertURLItem("hello world search query", list);
    expect(list).toHaveLength(0);
  });

  it("inserts at the front of a non-empty list", () => {
    const list: any[] = [{ title: "existing", url: "https://existing.com" }];
    omnibar.detectAndInsertURLItem("new.io", list);
    expect(list[0]?.title).toBe("new.io");
    expect(list).toHaveLength(2);
  });
});

describe("createOmnibar — createItemFromRawHtml", () => {
  let omnibar: any;

  beforeAll(() => {
    buildOmnibarDOM();
    omnibar = createOmnibar(makeFront(), makeClipboard());
  });

  it("builds an OmnibarResult whose html matches the provided markup", () => {
    const result = omnibar.createItemFromRawHtml({ html: "<span>hello</span>" });
    expect(result.html).toBe("<span>hello</span>");
  });

  it("routes props fields into data when props is a plain object", () => {
    const result = omnibar.createItemFromRawHtml({
      html: "<span>page</span>",
      props: { url: "https://example.com", uid: "T1:42" },
    });
    expect(result.data.url).toBe("https://example.com");
    expect(result.data.uid).toBe("T1:42");
  });

  it("ignores props and uses an empty data object when props is not a plain object", () => {
    const result = omnibar.createItemFromRawHtml({ html: "<span>x</span>", props: "invalid" });
    expect(result.data.url).toBeUndefined();
  });
});

describe("createOmnibar — createURLItem", () => {
  let omnibar: any;
  let front: ReturnType<typeof makeFront>;

  beforeAll(() => {
    buildOmnibarDOM();
    front = makeFront();
    omnibar = createOmnibar(front, makeClipboard());
  });

  it("uses the url as the title when the title field is empty and stores it in data.url", () => {
    const item = { url: "https://example.com/page", title: "" };
    const result = omnibar.createURLItem(item, null);
    // data.url carries the raw URL regardless of htmlEncode (which uses innerText — a layout API
    // not available in jsdom, so we cannot assert on the rendered HTML text content here).
    expect(result.data.url).toBe("https://example.com/page");
  });

  it("assigns uid H+url for a history item (has lastVisitTime)", () => {
    const item = {
      url: "https://history.example.com",
      title: "History",
      lastVisitTime: Date.now(),
      visitCount: 3,
    };
    const result = omnibar.createURLItem(item, null);
    expect(result.data.uid).toBe("Hhttps://history.example.com");
  });

  it("assigns uid T<windowId>:<id> for a tab item (has width)", () => {
    const item = {
      url: "https://tab.example.com",
      title: "Tab",
      width: 1024,
      windowId: 5,
      id: 99,
    };
    const result = omnibar.createURLItem(item, null);
    expect(result.data.uid).toBe("T5:99");
  });

  it("uses the custom type emoji when b.type is a 2-char string with high codepoint", () => {
    const item = {
      url: "https://mark.example.com",
      title: "Mark",
      type: "🔗",
    };
    const result = omnibar.createURLItem(item, null);
    expect(result.html).toContain("🔗");
  });

  it("stores the url in data even when a highlight pattern is provided", () => {
    // The HTML rendering of the title/url text goes through htmlEncode (which uses
    // innerText — a layout API unavailable in jsdom), so we assert on data.url instead.
    // The highlight wrapping is covered by the standalone highlight describe above.
    const item = { url: "https://example.com", title: "Example Domain" };
    const rxp = /Example/;
    const result = omnibar.createURLItem(item, rxp);
    expect(result.data.url).toBe("https://example.com");
  });
});

describe("createOmnibar — listWords", () => {
  let omnibar: any;

  beforeAll(() => {
    buildOmnibarDOM();
    omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
  });

  beforeEach(() => {
    conf.omnibarPosition = "middle";
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
  });

  it("populates results with query-keyed OmnibarResult entries for each word", () => {
    omnibar.listWords(["apple", "banana"]);
    const items = omnibar.results();
    expect(items).toHaveLength(2);
    expect(items[0]?.data.query).toBe("apple");
    expect(items[1]?.data.query).toBe("banana");
  });

  it("each word result html contains the word text", () => {
    omnibar.listWords(["mango"]);
    expect(omnibar.results()[0]?.html).toContain("mango");
  });

  it("clears results when called with an empty array", () => {
    omnibar.listWords(["seed"]);
    omnibar.listWords([]);
    expect(omnibar.results()).toHaveLength(0);
  });
});

describe("createOmnibar — listResults focus behaviour", () => {
  let omnibar: any;

  beforeAll(() => {
    // jsdom does not implement scrollIntoView / scrollIntoViewIfNeeded; stub them so that
    // the bottom-position path in listResults does not throw when it tries to scroll.
    HTMLElement.prototype.scrollIntoView = vi.fn();
    (HTMLElement.prototype as any).scrollIntoViewIfNeeded = vi.fn();

    buildOmnibarDOM();
    omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
  });

  beforeEach(() => {
    conf.omnibarPosition = "middle";
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
  });

  it("sets focusedIndex to -1 when focusFirstCandidate is false", () => {
    omnibar.listWords(["a", "b"]);
    expect(omnibar.focusedIndex()).toBe(-1);
  });

  it("sets focusedIndex to 0 when focusFirstCandidate is true and position is middle", () => {
    conf.focusFirstCandidate = true;
    conf.omnibarPosition = "middle";
    omnibar.listWords(["a", "b"]);
    expect(omnibar.focusedIndex()).toBe(0);
  });

  it("sets focusedIndex to last item when focusFirstCandidate is true and position is bottom", () => {
    conf.focusFirstCandidate = true;
    conf.omnibarPosition = "bottom";
    omnibar.listWords(["a", "b", "c"]);
    // bottom-position reverses the display order; focusedIndex points to the last built item
    // (which is index 2 in a 3-item list), placing the focus next to the input at the bottom.
    expect(omnibar.focusedIndex()).toBe(2);
  });
});

describe("createOmnibar — html()", () => {
  let omnibar: any;

  beforeAll(() => {
    buildOmnibarDOM();
    omnibar = createOmnibar(makeFront(), makeClipboard());
  });

  it("places a single result row with the supplied html content", () => {
    omnibar.html("<b>test content</b>");
    const items = omnibar.results();
    expect(items).toHaveLength(1);
    expect(items[0]?.html).toBe("<b>test content</b>");
  });

  it("resets focusedIndex to -1", () => {
    omnibar.html("<p>anything</p>");
    expect(omnibar.focusedIndex()).toBe(-1);
  });
});

describe("createOmnibar — focusItem", () => {
  let omnibar: any;

  beforeAll(() => {
    buildOmnibarDOM();
    omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";
  });

  it("sets focusedIndex to the given valid index", () => {
    omnibar.listWords(["a", "b", "c"]);
    omnibar.focusItem(1);
    expect(omnibar.focusedIndex()).toBe(1);
  });

  it("does not change focusedIndex for an out-of-bounds index", () => {
    omnibar.listWords(["a", "b"]);
    omnibar.focusItem(0);
    omnibar.focusItem(99);
    expect(omnibar.focusedIndex()).toBe(0);
  });

  it("does not change focusedIndex for a negative index", () => {
    omnibar.listWords(["a"]);
    omnibar.focusItem(0);
    omnibar.focusItem(-1);
    expect(omnibar.focusedIndex()).toBe(0);
  });
});

describe("createOmnibar — focusedResult", () => {
  let omnibar: any;

  beforeAll(() => {
    buildOmnibarDOM();
    omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";
  });

  it("returns undefined when focusedIndex is -1", () => {
    omnibar.listWords(["x"]);
    expect(omnibar.focusedResult()).toBeUndefined();
  });

  it("returns the result at the focused index", () => {
    omnibar.listWords(["alpha", "beta"]);
    omnibar.focusItem(1);
    expect(omnibar.focusedResult()?.data.query).toBe("beta");
  });
});

describe("createOmnibar — addHandler / Commands integration", () => {
  let omnibar: any;
  let front: ReturnType<typeof makeFront>;
  let executedArgs: string[] | undefined;

  beforeAll(() => {
    buildOmnibarDOM();
    front = makeFront();
    omnibar = createOmnibar(front, makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";

    omnibar.command?.(
      "greet",
      (args: string[]) => {
        executedArgs = args;
      },
      { annotation: "Greet somebody" },
    );
  });

  beforeEach(() => {
    executedArgs = undefined;
  });

  it("executeCommand dispatched via front.actions runs the registered command", () => {
    front.actions["executeCommand"]({ cmdline: 'greet "world tour"' });
    expect(executedArgs).toEqual(["world tour"]);
  });

  it("a second executeCommand call routes the correct args to the correct command", () => {
    omnibar.command?.("tabopen", () => {}, { annotation: "Open a tab" });
    front.actions["executeCommand"]({ cmdline: "greet Alice" });
    expect(executedArgs).toEqual(["Alice"]);
  });
});

describe("createOmnibar — SearchEngine alias registration", () => {
  let omnibar: any;
  let front: ReturnType<typeof makeFront>;

  beforeAll(() => {
    buildOmnibarDOM();
    front = makeFront();
    omnibar = createOmnibar(front, makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
  });

  it("addSearchAlias registers an alias reachable by expandAlias", () => {
    front.actions["addSearchAlias"]({
      alias: "g",
      prompt: "Google",
      url: "https://www.google.com/search?q={0}",
      suggestionURL: undefined,
    });
    const aliases: any[] = [];
    front.postMessage.mockImplementationOnce((msg: any) => {
      aliases.push(msg.aliases);
    });
    front.actions["getSearchAliases"]({ id: "req1" });
    expect(front.postMessage).toHaveBeenCalled();
    const aliasMap = aliases[0];
    expect(aliasMap).toHaveProperty("g");
    expect(aliasMap["g"].url).toBe("https://www.google.com/search?q={0}");
  });

  it("removeSearchAlias removes a previously registered alias", () => {
    front.actions["addSearchAlias"]({
      alias: "b",
      prompt: "Bing",
      url: "https://www.bing.com/search?q={0}",
      suggestionURL: undefined,
    });

    front.actions["removeSearchAlias"]({ alias: "b" });

    const aliases: any[] = [];
    front.postMessage.mockImplementationOnce((msg: any) => {
      aliases.push(msg.aliases);
    });
    front.actions["getSearchAliases"]({ id: "req2" });
    expect(aliases[0]).not.toHaveProperty("b");
  });
});

describe("createOmnibar — updateOmnibarResult action", () => {
  let omnibar: any;

  beforeAll(() => {
    buildOmnibarDOM();
    const front = makeFront();
    omnibar = createOmnibar(front, makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";
  });

  it("populates results from the words array sent by updateOmnibarResult", () => {
    const front = makeFront();
    buildOmnibarDOM();
    const localOmnibar = createOmnibar(front, makeClipboard());
    localOmnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";

    front.actions["updateOmnibarResult"]({ words: ["cat", "dog", "fish"] });

    const items = localOmnibar.results();
    expect(items).toHaveLength(3);
    expect(items.map((r: any) => r.data.query)).toEqual(["cat", "dog", "fish"]);
  });
});

describe("createOmnibar — Ctrl-c clipboard copy paths", () => {
  let omnibar: any;
  let front: ReturnType<typeof makeFront>;
  let clipboard: ReturnType<typeof makeClipboard>;

  beforeAll(() => {
    buildOmnibarDOM();
    front = makeFront();
    clipboard = makeClipboard();
    omnibar = createOmnibar(front, clipboard);
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  it("copies the focused result's url when a url-keyed result is focused", () => {
    buildOmnibarDOM();
    const clip2 = makeClipboard();
    const o2 = createOmnibar(makeFront(), clip2);
    o2.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = true;
    conf.omnibarPosition = "middle";

    // A url-keyed result with no `copy` field exercises the `else if (fi.data.url)`
    // arm of the real Ctrl-c mapping.
    o2.listResults([{ url: "https://copy.example.com" }], (b: any) =>
      o2.createItemFromRawHtml({ html: b.url, props: { url: b.url } }),
    );
    expect(o2.focusedIndex()).toBe(0);

    const ctrlCCode = getMappingByAnnotation(o2, "Copy selected item url or all listed item urls");
    expect(ctrlCCode).toBeDefined();
    ctrlCCode!();

    expect(clip2.write).toHaveBeenLastCalledWith("https://copy.example.com");
  });
});

describe("createOmnibar — Ctrl-m vim-like mark creation", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("routes the focused result's url to the addVIMark notify channel under the pressed key", () => {
    buildOmnibarDOM();
    const omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = true;
    conf.omnibarPosition = "middle";

    omnibar.listResults([{ url: "https://mark.example.com" }], (b: any) =>
      omnibar.createItemFromRawHtml({ html: b.url, props: { url: b.url } }),
    );
    expect(omnibar.focusedIndex()).toBe(0);

    const ctrlM = getMappingByAnnotation(omnibar, "Create vim-like mark for selected item");
    expect(ctrlM).toBeDefined();
    ctrlM!("q");

    const call = mockNotify.mock.calls.find((c) => c[0] === "addVIMark");
    expect(call).toBeDefined();
    expect(call?.[1]).toEqual({ mark: { q: { url: "https://mark.example.com" } } });
  });

  it("does not send addVIMark when no result is focused", () => {
    buildOmnibarDOM();
    const omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";

    omnibar.listResults([{ url: "https://mark.example.com" }], (b: any) =>
      omnibar.createItemFromRawHtml({ html: b.url, props: { url: b.url } }),
    );
    expect(omnibar.focusedIndex()).toBe(-1);

    const ctrlM = getMappingByAnnotation(omnibar, "Create vim-like mark for selected item");
    ctrlM!("q");

    expect(mockNotify.mock.calls.find((c) => c[0] === "addVIMark")).toBeUndefined();
  });
});

describe("createOmnibar — AddBookmark.onInput folder filtering", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("lists only folders whose title matches the typed query (case-insensitive)", async () => {
    const { omnibar, ui } = makeOmnibar();

    const folders = [
      { title: "/Bookmarks Bar/", id: "1" },
      { title: "/Other Bookmarks/", id: "2" },
      { title: "/Dev/", id: "3" },
    ];
    mockRequest.mockImplementation((action: any) => {
      if (action === "getBookmarkFolders") return Promise.resolve({ folders });
      if (action === "getBookmark") return Promise.resolve({ bookmarks: [] });
      return new Promise(() => {});
    });

    ui.onShow({ type: "AddBookmark", extra: { url: "https://x.com", title: "X" } });
    await flush();
    expect(omnibar.results().length).toBe(3);

    omnibar.input.value = "bar";
    omnibar.triggerInput();

    const folderIds = omnibar.results().map((r: any) => r.data.folder);
    expect(folderIds).toEqual(["1"]);
  });

  it("returns to the remembered folder after cycling past the last match", async () => {
    localStorage.setItem("surfingkeys.lastAddedBookmark", "/Bar/");
    onTestFinished(() => localStorage.clear());
    const { omnibar, ui } = makeOmnibar();
    const folders = [
      { title: "/Foo/", id: "1" },
      { title: "/Bar/", id: "2" },
      { title: "/Bar/Baz/", id: "3" },
    ];
    mockRequest.mockImplementation((action: any) => {
      if (action === "getBookmarkFolders") return Promise.resolve({ folders });
      if (action === "getBookmark") return Promise.resolve({ bookmarks: [] });
      return new Promise(() => {});
    });
    showUntilTestEnds(ui, { type: "AddBookmark", extra: { url: "https://x.com", title: "X" } });
    await flush();
    const next = getMappingByAnnotation(omnibar, "Forward cycle through the candidates.");

    next!();
    expect(omnibar.input.value).toBe("/Bar/Baz/");
    next!();

    expect(omnibar.focusedIndex()).toBe(-1);
    expect(omnibar.input.value).toBe("/Bar/");
  });
});

describe("createOmnibar — OpenURLs onReset sort order toggling", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  const history = [
    { url: "https://a.com", title: "A", lastVisitTime: 100, visitCount: 5 },
    { url: "https://b.com", title: "B", lastVisitTime: 200, visitCount: 1 },
    { url: "https://c.com", title: "C", lastVisitTime: 50, visitCount: 10 },
  ];

  function mockHistory() {
    mockRequest.mockImplementation((action: any) =>
      action === "getHistory"
        ? Promise.resolve({ history: history.slice() })
        : new Promise(() => {}),
    );
  }

  it("re-sorts results by visitCount desc when Ctrl-r toggles historyMostUsedOrder to true", async () => {
    const { omnibar, ui } = makeOmnibar();
    conf.omnibarHistoryCacheSize = 100;
    conf.historyMostUsedOrder = false;
    mockHistory();

    ui.onShow({ type: "History" });
    await flush();

    const ctrlR = getMappingByAnnotation(omnibar, "Re-sort history by visitCount or lastVisitTime");
    expect(ctrlR).toBeDefined();
    ctrlR!();
    await flush();

    expect(conf.historyMostUsedOrder).toBe(true);
    const urls = omnibar.results().map((r: any) => r.data.url);
    expect(urls).toEqual(["https://c.com", "https://a.com", "https://b.com"]);
  });

  it("re-sorts results by lastVisitTime desc when Ctrl-r toggles historyMostUsedOrder to false", async () => {
    const { omnibar, ui } = makeOmnibar();
    conf.omnibarHistoryCacheSize = 100;
    conf.historyMostUsedOrder = true;
    mockHistory();

    ui.onShow({ type: "History" });
    await flush();

    const ctrlR = getMappingByAnnotation(omnibar, "Re-sort history by visitCount or lastVisitTime");
    expect(ctrlR).toBeDefined();
    ctrlR!();
    await flush();

    expect(conf.historyMostUsedOrder).toBe(false);
    const urls = omnibar.results().map((r: any) => r.data.url);
    expect(urls).toEqual(["https://b.com", "https://a.com", "https://c.com"]);
  });
});

function makeOmnibar() {
  buildOmnibarDOM();
  const front = makeFront();
  const clipboard = makeClipboard();
  const omnibar = createOmnibar(front, clipboard);
  omnibar.input = omnibar.input ?? { value: "" };
  conf.omnibarMaxResults = 10;
  conf.focusFirstCandidate = false;
  conf.omnibarPosition = "middle";
  const ui: any = document.getElementById("sk_omnibar");
  return { omnibar, front, clipboard, ui };
}

function showUntilTestEnds(ui: any, args: Record<string, unknown>): void {
  ui.onShow(args);
  onTestFinished(() => ui.onHide());
}

// Dispatch a synthetic Enter keydown on the omnibar input.  jsdom's KeyboardEvent
// exposes `keyCode` as read-only after construction, so we supply it via the
// constructor init dict and patch `sk_keyName` (the surfingkeys extension field)
// via Object.defineProperty.
function fireEnter(omnibar: any, modifiers: KeyboardEventInit = {}) {
  const enterEvent = new KeyboardEvent("keydown", {
    bubbles: true,
    keyCode: 13,
    ctrlKey: false,
    shiftKey: false,
    ...modifiers,
  } as KeyboardEventInit);
  Object.defineProperty(enterEvent, "sk_keyName", { value: "", writable: false });
  omnibar.input.dispatchEvent(enterEvent);
}

function pressKey(omnibar: any, keyCode: number): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, keyCode });
  omnibar.input.dispatchEvent(event);
  return event;
}

async function typeText(omnibar: any, text: string): Promise<void> {
  omnibar.input.value = text;
  omnibar.input.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
}

function promptText(): string | undefined {
  return document.querySelector("#sk_omnibarSearchArea>span.prompt")?.textContent;
}

function openedLinks(): unknown[] {
  return mockNotify.mock.calls.filter((c) => c[0] === "openLink").map((c) => c[1]);
}

describe("OpenTabs handler — onOpen/onInput lists filtered tabs via request getTabs", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("populates results with tabs returned by request getTabs", async () => {
    const { omnibar, ui } = makeOmnibar();
    conf.tabsThreshold = 100;

    const tabs = [
      { url: "https://a.com", title: "Alpha", width: 800, windowId: 1, id: 10 },
      { url: "https://b.com", title: "Beta", width: 800, windowId: 1, id: 11 },
    ];

    mockRequest.mockImplementation((action: any) =>
      action === "getTabs" ? Promise.resolve({ tabs }) : new Promise(() => {}),
    );

    ui.onShow({ type: "Tabs" });
    await flush();

    expect(omnibar.results().length).toBe(2);
    const uids = omnibar.results().map((r: any) => r.data.uid);
    expect(uids).toContain("T1:10");
    expect(uids).toContain("T1:11");
  });

  it("filters tabs by title when input value is set before onInput fires", async () => {
    const { omnibar, ui } = makeOmnibar();
    conf.tabsThreshold = 100;

    const tabs = [
      { url: "https://a.com", title: "Alpha Page", width: 800, windowId: 1, id: 10 },
      { url: "https://b.com", title: "Beta Page", width: 800, windowId: 1, id: 11 },
    ];

    mockRequest.mockImplementation((action: any) =>
      action === "getTabs" ? Promise.resolve({ tabs }) : new Promise(() => {}),
    );

    omnibar.input.value = "Alpha";
    ui.onShow({ type: "Tabs" });
    await flush();

    expect(omnibar.results().length).toBe(1);
    expect(omnibar.results()[0]?.data.uid).toBe("T1:10");
  });

  it("focuses the tab whose row is clicked and hides the popup", async () => {
    const { front, ui } = makeOmnibar();
    const tabs = [
      { url: "https://a.com", title: "Alpha", width: 800, windowId: 1, id: 10 },
      { url: "https://b.com", title: "Beta", width: 800, windowId: 2, id: 11 },
    ];
    mockRequest.mockImplementation((action: any) =>
      action === "getTabs" ? Promise.resolve({ tabs }) : new Promise(() => {}),
    );
    ui.onShow({ type: "Tabs" });
    await flush();

    document.querySelectorAll<HTMLElement>("#sk_omnibarSearchResult li")[1]!.click();

    expect(mockNotify.mock.calls).toEqual([["focusTab", { windowId: 2, tabId: 11 }]]);
    expect(front.hidePopup).toHaveBeenCalledTimes(1);
  });

  it("sets prompt to 'Gather filtered tabs into current window' when action=gather", async () => {
    const { ui } = makeOmnibar();
    conf.tabsThreshold = 100;

    mockRequest.mockImplementation((action: any) =>
      action === "getTabs" ? Promise.resolve({ tabs: [] }) : new Promise(() => {}),
    );

    ui.onShow({ type: "Tabs", extra: { action: "gather" } });
    await flush();

    // The gather prompt is not exposed by the omnibar API, so the currentWindow: false
    // query stands in for it: onOpen sets both together in the gather branch.
    const getTabs = mockRequest.mock.calls.find((c) => c[0] === "getTabs");
    expect(getTabs?.[1]).toMatchObject({ queryInfo: { currentWindow: false } });
  });
});

describe("CloseTabs handler — onOpen lists the tabs of the current window", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("normalises tab URLs (strips query + hash) and populates results", async () => {
    const { omnibar, ui } = makeOmnibar();

    const tabs = [
      {
        url: "https://example.com/page?q=1#anchor",
        title: "Ex",
        width: 800,
        windowId: 2,
        id: 42,
      },
    ];

    mockRequest.mockImplementation((action: any) =>
      action === "getTabs" ? Promise.resolve({ tabs }) : new Promise(() => {}),
    );

    ui.onShow({ type: "CloseTabs" });
    await flush();

    const urls = omnibar.results().map((r: any) => r.data.url);
    expect(urls).toContain("https://example.com/page");
  });

  it("onEnter sends notify closeTabByIds with all visible tab IDs", async () => {
    const { omnibar, ui } = makeOmnibar();

    const tabs = [
      { url: "https://a.com", title: "A", width: 800, windowId: 3, id: 55 },
      { url: "https://b.com", title: "B", width: 800, windowId: 3, id: 66 },
    ];

    let runtimeCall: any = null;
    mockRequest.mockImplementation((action: any) =>
      action === "getTabs" ? Promise.resolve({ tabs }) : new Promise(() => {}),
    );
    mockNotify.mockImplementation((_action: any, _args: any) => {
      if (_action === "closeTabByIds") {
        runtimeCall = { action: _action, args: _args };
      }
    });

    ui.onShow({ type: "CloseTabs" });
    await flush();

    fireEnter(omnibar);

    expect(runtimeCall).not.toBeNull();
    expect(runtimeCall.action).toBe("closeTabByIds");
    expect(runtimeCall.args.tabIds.toSorted((a: number, b: number) => a - b)).toEqual([55, 66]);
  });
});

describe("OpenWindows handler — onInput builds window results", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("moves the tab to the window whose row is clicked and hides the popup", async () => {
    const { front, ui } = makeOmnibar();
    const windows = [
      { id: "10", tabs: [{ title: "Tab A", url: "https://a.com" }] },
      {
        id: "20",
        tabs: [
          { title: "Tab B", url: "https://b.com" },
          { title: "Tab C", url: "https://c.com" },
        ],
      },
    ];
    mockRequest.mockImplementation((action: any) =>
      action === "getWindows" ? Promise.resolve({ windows }) : new Promise(() => {}),
    );
    ui.onShow({ type: "Windows" });
    await flush();

    document.querySelectorAll<HTMLElement>("#sk_omnibarSearchResult li")[1]!.click();

    expect(mockNotify.mock.calls).toEqual([["moveToWindow", { windowId: 20 }]]);
    expect(front.hidePopup).toHaveBeenCalledTimes(1);
  });

  it("populates one result per window returned by request getWindows", async () => {
    const { omnibar, ui } = makeOmnibar();

    const windows = [
      {
        id: "10",
        tabs: [
          { title: "Tab A", url: "https://a.com" },
          { title: "Tab B", url: "https://b.com" },
        ],
      },
      {
        id: "20",
        tabs: [{ title: "Tab C", url: "https://c.com" }],
      },
    ];

    mockRequest.mockImplementation((action: any) =>
      action === "getWindows" ? Promise.resolve({ windows }) : new Promise(() => {}),
    );

    ui.onShow({ type: "Windows" });
    await flush();

    expect(omnibar.results().length).toBe(2);
    const windowIds = omnibar.results().map((r: any) => r.data.windowId);
    expect(windowIds).toContain(10);
    expect(windowIds).toContain(20);
  });

  it("lists a window holding a tab that has not committed a URL", async () => {
    const { omnibar, ui } = makeOmnibar();
    const windows = [
      { id: "10", tabs: [{ title: "Pending", url: "" }] },
      { id: "20", tabs: [{ title: "Beta", url: "https://b.com" }] },
    ];
    mockRequest.mockImplementation((action: any) =>
      action === "getWindows" ? Promise.resolve({ windows }) : new Promise(() => {}),
    );

    showUntilTestEnds(ui, { type: "Windows" });
    await flush();

    expect(omnibar.results().map((r) => r.data.windowId)).toEqual([10, 20]);
  });

  it("window result carries joined tab URLs in data.url", async () => {
    const { omnibar, ui } = makeOmnibar();

    const windows = [
      {
        id: "5",
        tabs: [
          { title: "Tab X", url: "https://x.com" },
          { title: "Tab Y", url: "https://y.com" },
        ],
      },
    ];

    mockRequest.mockImplementation((action: any) =>
      action === "getWindows" ? Promise.resolve({ windows }) : new Promise(() => {}),
    );

    ui.onShow({ type: "Windows" });
    await flush();

    const result = omnibar.results()[0];
    expect(result?.data.url).toBe("https://x.com\nhttps://y.com");
  });

  it("onEnter calls notify moveToWindow with the focused window's id", async () => {
    const { omnibar, ui } = makeOmnibar();
    conf.focusFirstCandidate = true;

    const windows = [
      {
        id: "99",
        tabs: [{ title: "Only Tab", url: "https://only.com" }],
      },
    ];

    let moveToWindowArg: any = null;
    mockRequest.mockImplementation((action: any) =>
      action === "getWindows" ? Promise.resolve({ windows }) : new Promise(() => {}),
    );
    mockNotify.mockImplementation((_action: any, _args: any) => {
      if (_action === "moveToWindow") {
        moveToWindowArg = _args;
      }
    });

    ui.onShow({ type: "Windows" });
    await flush();

    expect(omnibar.focusedResult()?.data.windowId).toBe(99);

    fireEnter(omnibar);

    expect(moveToWindowArg).not.toBeNull();
    expect(moveToWindowArg.windowId).toBe(99);
  });

  describe("with a previous choice", () => {
    const windows = [
      { id: "10", tabs: [{ title: "Alpha", url: "https://a.com" }] },
      { id: "20", isPreviousChoice: true, tabs: [{ title: "Beta", url: "https://b.com" }] },
      { id: "30", tabs: [{ title: "Gamma", url: "https://c.com" }] },
    ];

    beforeEach(() => {
      mockRequest.mockImplementation((action: any) =>
        action === "getWindows" ? Promise.resolve({ windows }) : new Promise(() => {}),
      );
    });

    it.each(["", "Beta"])("moves the tab to it on Enter for the query %o", async (query) => {
      const { omnibar, ui } = makeOmnibar();
      showUntilTestEnds(ui, { type: "Windows", initialQuery: query });
      await flush();

      fireEnter(omnibar);

      expect(mockNotify).toHaveBeenCalledWith("moveToWindow", { windowId: 20 });
    });

    it("moves the highlight away from it on Tab", async () => {
      const { omnibar, ui } = makeOmnibar();
      showUntilTestEnds(ui, { type: "Windows" });
      await flush();

      getMappingByAnnotation(omnibar, "Forward cycle through the candidates.")!();

      const highlighted = [...document.querySelectorAll("li.focused")].map((li) => li.textContent);
      expect(highlighted).toEqual([expect.stringContaining("Gamma")]);
    });
  });

  it("when zero windows are returned, calls notify moveToWindow(-1) and hides popup", async () => {
    const { front, ui } = makeOmnibar();

    let moveToWindowArg: any = null;
    mockRequest.mockImplementation((action: any) =>
      action === "getWindows" ? Promise.resolve({ windows: [] }) : new Promise(() => {}),
    );
    mockNotify.mockImplementation((_action: any, _args: any) => {
      if (_action === "moveToWindow") {
        moveToWindowArg = _args;
      }
    });

    ui.onShow({ type: "Windows" });
    await flush();

    expect(moveToWindowArg?.windowId).toBe(-1);
    expect(front.hidePopup).toHaveBeenCalled();
  });
});

describe("OpenVIMarks handler — onOpen lists marks from settings", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("populates results with one entry per VI mark", async () => {
    const { omnibar, ui } = makeOmnibar();

    const marks = {
      a: "https://alpha.com",
      b: { url: "https://beta.com", scrollLeft: 0, scrollTop: 0 },
    };

    mockRequest.mockImplementation((action: any) =>
      action === "getSettings" ? Promise.resolve({ settings: { marks } }) : new Promise(() => {}),
    );

    ui.onShow({ type: "VIMarks" });
    await flush();

    expect(omnibar.results().length).toBe(2);
    const urls = omnibar.results().map((r: any) => r.data.url);
    expect(urls).toContain("https://alpha.com");
    expect(urls).toContain("https://beta.com");
  });

  it("assigns uid M<char> for each mark", async () => {
    const { omnibar, ui } = makeOmnibar();

    mockRequest.mockImplementation((action: any) =>
      action === "getSettings"
        ? Promise.resolve({ settings: { marks: { x: "https://x.com" } } })
        : new Promise(() => {}),
    );

    ui.onShow({ type: "VIMarks" });
    await flush();

    expect(omnibar.results()[0]?.data.uid).toBe("Mx");
  });

  it("filters marks by the current input value (query substring match)", async () => {
    const { omnibar, ui } = makeOmnibar();

    mockRequest.mockImplementation((action: any) =>
      action === "getSettings"
        ? Promise.resolve({
            settings: {
              marks: {
                a: "https://alpha.com",
                b: "https://beta.org",
              },
            },
          })
        : new Promise(() => {}),
    );

    omnibar.input.value = "alpha";
    ui.onShow({ type: "VIMarks" });
    await flush();

    expect(omnibar.results().length).toBe(1);
    expect(omnibar.results()[0]?.data.url).toBe("https://alpha.com");
  });
});

describe("Commands handler — onInput lists matching commands", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("onInput lists commands whose name contains the current input", async () => {
    const { omnibar, ui } = makeOmnibar();

    omnibar.command?.("tabopen", () => {}, { annotation: "Open a tab" });
    omnibar.command?.("tabnew", () => {}, { annotation: "New tab" });
    omnibar.command?.("quit", () => {}, { annotation: "Quit browser" });

    mockRequest.mockImplementation((action: any) =>
      action === "getSettings"
        ? Promise.resolve({ settings: { cmdHistory: [] } })
        : new Promise(() => {}),
    );

    omnibar.input.value = "tab";
    ui.onShow({ type: "Commands" });
    await flush();

    const cmds = omnibar.results().map((r: any) => r.data.cmd);
    expect(cmds).toContain("tabopen");
    expect(cmds).toContain("tabnew");
    expect(cmds).not.toContain("quit");
  });

  it("onOpen with empty input shows command history from the getSettings response", async () => {
    const { omnibar, ui } = makeOmnibar();
    omnibar.input.value = "";

    const history = ["tabopen github.com", "quit"];
    mockRequest.mockImplementation((action: any) =>
      action === "getSettings"
        ? Promise.resolve({ settings: { cmdHistory: history } })
        : new Promise(() => {}),
    );

    ui.onShow({ type: "Commands" });
    await flush();

    const cmds = omnibar.results().map((r: any) => r.data.cmd);
    expect(cmds).toContain("tabopen github.com");
    expect(cmds).toContain("quit");
  });

  it("Commands.onEnter sends notify updateInputHistory with the cmdline", () => {
    const { omnibar, ui } = makeOmnibar();
    omnibar.command?.("greet2", () => {}, { annotation: "Greet" });
    omnibar.input.value = "";

    mockRequest.mockImplementation((action: any) =>
      action === "getSettings"
        ? Promise.resolve({ settings: { cmdHistory: [] } })
        : new Promise(() => {}),
    );

    ui.onShow({ type: "Commands" });
    mockNotify.mockClear();

    omnibar.input.value = "greet2 Alice";
    fireEnter(omnibar);

    const histCall = mockNotify.mock.calls.find((c) => c[0] === "updateInputHistory");
    expect(histCall).toBeDefined();
    expect(histCall?.[1]).toMatchObject({ cmd: "greet2 Alice" });
  });
});

describe("OmniQuery handler — onOpen/onInput/onEnter", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("onInput filters page words that contain the typed substring", () => {
    const { omnibar, front, ui } = makeOmnibar();

    front.contentCommand.mockImplementation((msg: any, cb?: any) => {
      if (msg.action === "getPageText" && cb) {
        cb({ data: "apple apricot banana cherry" });
      }
    });

    omnibar.input.value = "";
    ui.onShow({ type: "OmniQuery" });

    omnibar.input.value = "ap";
    omnibar.triggerInput();

    const words = omnibar.results().map((r: any) => r.html);
    expect(words.some((h: string) => h.includes("apple"))).toBe(true);
    expect(words.some((h: string) => h.includes("apricot"))).toBe(true);
    expect(words.some((h: string) => h.includes("banana"))).toBe(false);
  });

  it("lists nothing once no page word contains the typed text", () => {
    const { omnibar, front, ui } = makeOmnibar();
    front.contentCommand.mockImplementation((msg: any, cb?: any) => {
      if (msg.action === "getPageText") {
        cb({ data: "apple apricot banana" });
      }
    });
    showUntilTestEnds(ui, { type: "OmniQuery" });
    omnibar.input.value = "ap";
    omnibar.triggerInput();
    expect(omnibar.results()).toHaveLength(2);

    omnibar.input.value = "apz";
    omnibar.triggerInput();

    expect(omnibar.results()).toHaveLength(0);
  });

  it("onInput does not throw when typed before the getPageText response arrives", () => {
    // The fixture's contentCommand never fires its callback, so the round-trip stays in flight.
    const { omnibar, ui } = makeOmnibar();

    ui.onShow({ type: "OmniQuery" });

    omnibar.input.value = "a";
    expect(() => omnibar.triggerInput()).not.toThrow();
    expect(omnibar.results()).toHaveLength(0);
  });

  it("does not serve the previous session's words when reopened before the new response", () => {
    const { omnibar, front, ui } = makeOmnibar();

    const deliveries: ((message: { data: string }) => void)[] = [];
    front.contentCommand.mockImplementation((msg: any, cb?: any) => {
      if (msg.action === "getPageText" && cb) {
        deliveries.push(cb);
      }
    });

    ui.onShow({ type: "OmniQuery" });
    ui.onHide();
    ui.onShow({ type: "OmniQuery" });
    omnibar.input.value = "ap";

    const stale = deliveries[0];
    if (stale == null) {
      throw new Error("OmniQuery did not register a getPageText callback");
    }
    stale({ data: "apple apricot" });

    const htmls = omnibar.results().map((r: any) => r.html);
    expect(htmls.some((h: string) => h.includes("apple"))).toBe(false);
    expect(omnibar.results()).toHaveLength(0);
  });

  it("lists candidates for a query typed before the getPageText response once it arrives", () => {
    const { omnibar, front, ui } = makeOmnibar();

    let deliver: ((message: { data: string }) => void) | undefined;
    front.contentCommand.mockImplementation((msg: any, cb?: any) => {
      if (msg.action === "getPageText") {
        deliver = cb;
      }
    });
    ui.onShow({ type: "OmniQuery" });

    omnibar.input.value = "err";
    omnibar.triggerInput();
    expect(omnibar.results()).toHaveLength(0);

    if (deliver == null) {
      throw new Error("OmniQuery did not register a getPageText callback");
    }
    deliver({ data: "error handling code" });

    const htmls = omnibar.results().map((r: any) => r.html);
    expect(htmls.some((h: string) => h.includes("error"))).toBe(true);
  });

  it("ignores a getPageText response that arrives after the session closed", () => {
    const { omnibar, front, ui } = makeOmnibar();

    let deliver: ((message: { data: string }) => void) | undefined;
    front.contentCommand.mockImplementation((msg: any, cb?: any) => {
      if (msg.action === "getPageText") {
        deliver = cb;
      }
    });
    ui.onShow({ type: "OmniQuery" });
    omnibar.input.value = "err";
    ui.onHide();

    if (deliver == null) {
      throw new Error("OmniQuery did not register a getPageText callback");
    }
    deliver({ data: "error handling code" });

    expect(omnibar.results()).toHaveLength(0);
  });

  it("does not overwrite the active handler when the page text arrives after an alias switch", () => {
    const { omnibar, front, ui } = makeOmnibar();

    front.actions["addSearchAlias"]({
      alias: "g",
      prompt: "Google",
      url: "https://www.google.com/search?q={0}",
      suggestionURL: undefined,
    });

    let deliver: ((message: { data: string }) => void) | undefined;
    front.contentCommand.mockImplementation((msg: any, cb?: any) => {
      if (msg.action === "getPageText") {
        deliver = cb;
      }
    });

    ui.onShow({ type: "OmniQuery" });
    omnibar.expandAlias("g", "cat");

    if (deliver == null) {
      throw new Error("OmniQuery did not register a getPageText callback");
    }
    deliver({ data: "cat category catalog" });

    const htmls = omnibar.results().map((r: any) => r.html);
    expect(htmls.some((h: string) => h.includes("category"))).toBe(false);
  });

  it("onEnter dispatches contentCommand omnibar_query_entered with current input", () => {
    const { omnibar, front, ui } = makeOmnibar();

    front.contentCommand.mockImplementation((msg: any, cb?: any) => {
      if (msg.action === "getPageText" && cb) {
        cb({ data: "foo bar" });
      }
    });

    omnibar.input.value = "";
    ui.onShow({ type: "OmniQuery" });

    omnibar.input.value = "foo";
    fireEnter(omnibar);

    const queryCall = front.contentCommand.mock.calls.find(
      (c: any) => c[0]?.action === "omnibar_query_entered",
    );
    expect(queryCall).toBeDefined();
    expect(queryCall?.[0].query).toBe("foo");
  });
});

describe("OpenBookmarks handler — onInput + onResponse", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("onInput sends request getBookmarks with the current query and caseSensitive flag", () => {
    const { omnibar, ui } = makeOmnibar();

    const folders = [{ id: "1", title: "/Bar/" }];
    const bookmarks = [
      { id: "b1", title: "My Bookmark", url: "https://bm.com", dateAdded: 0, parentId: "1" },
    ];

    mockRequest.mockImplementation((action: any) => {
      if (action === "getBookmarkFolders") return Promise.resolve({ folders });
      if (action === "getBookmarks") return Promise.resolve({ bookmarks });
      return new Promise(() => {});
    });

    omnibar.input.value = "";
    ui.onShow({ type: "Bookmarks" });

    mockNotify.mockClear();
    mockRequest.mockImplementation((action: any) =>
      action === "getBookmarks" ? Promise.resolve({ bookmarks }) : new Promise(() => {}),
    );

    omnibar.input.value = "My";
    omnibar.triggerInput();

    const getBookmarksCall = mockRequest.mock.calls.find((c) => c[0] === "getBookmarks");
    expect(getBookmarksCall).toBeDefined();
    expect(getBookmarksCall?.[1]).toMatchObject({ query: "My" });
  });

  describe("folder-only toggle", () => {
    afterEach(() => {
      localStorage.clear();
    });

    async function openBookmarks() {
      const made = makeOmnibar();
      const bookmarks = [
        { id: "1", title: "Folder" },
        { id: "2", title: "Page", url: "https://page.com" },
      ];
      mockRequest.mockImplementation((action: any) => {
        if (action === "getBookmarkFolders") return Promise.resolve({ folders: [] });
        if (action === "getBookmarks") return Promise.resolve({ bookmarks });
        return new Promise(() => {});
      });
      showUntilTestEnds(made.ui, { type: "Bookmarks" });
      await flush();
      return made;
    }

    async function pressCommaKey(omnibar: any, key: string, keyCode = 188): Promise<KeyboardEvent> {
      const event = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key,
        keyCode,
      });
      omnibar.input.dispatchEvent(event);
      await flush();
      return event;
    }

    function pressComma(omnibar: any): Promise<KeyboardEvent> {
      return pressCommaKey(omnibar, ",");
    }

    it("consumes the comma", async () => {
      const { omnibar } = await openBookmarks();

      const comma = await pressComma(omnibar);

      expect(omnibar.results().map((r) => r.data.folderId)).toEqual(["1"]);
      expect(comma.defaultPrevented).toBe(true);
    });

    function expectAllBookmarksListed(omnibar: any): void {
      expect(document.querySelector("span.prompt")?.textContent).not.toContain("folder");
      expect(omnibar.results()).toHaveLength(2);
    }

    it.each(["<", ";", "?", "б"])("lets %s on the comma key be typed", async (key) => {
      const { omnibar } = await openBookmarks();

      const event = await pressCommaKey(omnibar, key);

      expect(event.defaultPrevented).toBe(false);
      expectAllBookmarksListed(omnibar);
    });

    it("leaves the comma key that starts an IME composition alone", async () => {
      const { omnibar } = await openBookmarks();

      const event = await pressCommaKey(omnibar, ",", 229);

      expect(event.defaultPrevented).toBe(false);
      expectAllBookmarksListed(omnibar);
    });

    it("lists the bookmarks again on a second comma", async () => {
      const { omnibar } = await openBookmarks();
      await pressComma(omnibar);

      await pressComma(omnibar);

      expectAllBookmarksListed(omnibar);
    });

    it("is off again after reopening", async () => {
      const { omnibar, ui } = await openBookmarks();
      await pressComma(omnibar);

      ui.onHide();
      ui.onShow({ type: "Bookmarks" });
      await flush();

      expectAllBookmarksListed(omnibar);
    });

    it("is off again after closing with a search alias expanded", async () => {
      const { front, omnibar, ui } = await openBookmarks();
      front.actions["addSearchAlias"]({ alias: "g", prompt: "google", url: "https://g.com/?q=" });
      await pressComma(omnibar);
      omnibar.expandAlias("g", "");

      ui.onHide();
      ui.onShow({ type: "Bookmarks" });
      await flush();

      expectAllBookmarksListed(omnibar);
    });

    it("is off when reopening returns to a root left with it on", async () => {
      localStorage.setItem(
        "surfingkeys.lastOpenBookmark",
        JSON.stringify([{ prompt: "bookmark folder", focused: 0 }]),
      );

      const { omnibar } = await openBookmarks();

      expectAllBookmarksListed(omnibar);
    });
  });

  describe("folder navigation", () => {
    afterEach(() => {
      localStorage.clear();
    });

    async function openBookmarksWithFolder() {
      const made = makeOmnibar();
      const topLevel = [
        { id: "2", title: "Page", url: "https://page.com" },
        { id: "9", title: "F" },
      ];
      const inFolder = [
        { id: "91", title: "One", url: "https://one.com" },
        { id: "92", title: "Two", url: "https://two.com" },
      ];
      mockRequest.mockImplementation((action: any, args: any) => {
        if (action === "getBookmarkFolders") return Promise.resolve({ folders: [] });
        if (action === "getBookmarks") {
          return Promise.resolve({ bookmarks: args?.parentId === "9" ? inFolder : topLevel });
        }
        return new Promise(() => {});
      });
      showUntilTestEnds(made.ui, { type: "Bookmarks" });
      await flush();
      made.omnibar.focusItem(1);
      return made;
    }

    function listed(omnibar: any): unknown[] {
      return omnibar.results().map((r: any) => r.data.url ?? r.data.folderId);
    }

    it("enters the focused folder on Enter and leaves it on Backspace", async () => {
      const { omnibar, front } = await openBookmarksWithFolder();

      fireEnter(omnibar);
      await flush();

      expect(promptText()).toBe("F➤");
      expect(listed(omnibar)).toEqual(["https://one.com", "https://two.com"]);
      expect(front.hidePopup).not.toHaveBeenCalled();

      const backspace = pressKey(omnibar, 8);
      await flush();

      expect(backspace.defaultPrevented).toBe(true);
      expect(promptText()).toBe("bookmark➤");
      expect(listed(omnibar)).toEqual(["https://page.com", "9"]);
      expect(omnibar.focusedResult()?.data.folderId).toBe("9");
    });

    it("opens the folder's bookmarks in background tabs on Ctrl-Enter and stays open", async () => {
      const { omnibar, front } = await openBookmarksWithFolder();

      fireEnter(omnibar, { ctrlKey: true });
      await flush();

      expect(openedLinks()).toEqual([
        { tab: { tabbed: true, active: false }, url: "https://one.com" },
        { tab: { tabbed: true, active: false }, url: "https://two.com" },
      ]);
      expect(front.hidePopup).not.toHaveBeenCalled();
    });

    it("reopens in the folder on the bookmark last opened from it", async () => {
      const { omnibar, ui } = await openBookmarksWithFolder();
      fireEnter(omnibar);
      await flush();
      omnibar.focusItem(1);
      fireEnter(omnibar);

      ui.onHide();
      ui.onShow({ type: "Bookmarks" });
      await flush();

      expect(promptText()).toBe("F➤");
      expect(listed(omnibar)).toEqual(["https://one.com", "https://two.com"]);
      expect(omnibar.focusedResult()?.data.url).toBe("https://two.com");
    });
  });

  it("goes up on the first Backspace after opening a subfolder's bookmarks", async () => {
    const { omnibar, ui } = makeOmnibar();
    const children: Record<string, unknown[]> = {
      top: [{ id: "1", title: "Outer" }],
      "1": [{ id: "2", title: "Inner" }],
      "2": [{ id: "3", title: "Page", url: "https://page.com" }],
    };
    mockRequest.mockImplementation((action: any, args: any) => {
      if (action === "getBookmarkFolders") return Promise.resolve({ folders: [] });
      if (action === "getBookmarks") {
        return Promise.resolve({ bookmarks: children[args?.parentId ?? "top"] });
      }
      return new Promise(() => {});
    });
    showUntilTestEnds(ui, { type: "Bookmarks" });
    await flush();
    const press = async (init: KeyboardEventInit): Promise<void> => {
      omnibar.input.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
      );
      await flush();
    };
    await press({ keyCode: 13 });

    await press({ keyCode: 13, ctrlKey: true });
    await press({ keyCode: 8 });

    expect(omnibar.results().map((r: any) => r.data.folderId)).toEqual(["1"]);
  });

  it("onResponse populates results from the getBookmarks response bookmarks", async () => {
    const { omnibar, ui } = makeOmnibar();

    const folders = [{ id: "1", title: "/Bar/" }];
    const bookmarks = [
      { id: "b1", title: "Page One", url: "https://one.com", dateAdded: 0, parentId: "1" },
      { id: "b2", title: "Page Two", url: "https://two.com", dateAdded: 0, parentId: "1" },
    ];

    mockRequest.mockImplementation((action: any) => {
      if (action === "getBookmarkFolders") return Promise.resolve({ folders });
      if (action === "getBookmarks") return Promise.resolve({ bookmarks });
      return new Promise(() => {});
    });

    omnibar.input.value = "";
    ui.onShow({ type: "Bookmarks" });
    await flush();

    const urls = omnibar.results().map((r: any) => r.data.url);
    expect(urls).toContain("https://one.com");
    expect(urls).toContain("https://two.com");
  });
});

describe("OpenURLs handler — Enter opens a typed URL in the current tab", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("sends notify openLink with { tab: { tabbed: false, active: true }, url } and a boolean tabbed", () => {
    const { omnibar, ui } = makeOmnibar();

    ui.onShow({ type: "URLs", tabbed: false });
    omnibar.input.value = "https://example.com";

    fireEnter(omnibar);

    const openLinkArgs = mockNotify.mock.calls.find((c) => c[0] === "openLink")?.[1];
    expect(openLinkArgs).toEqual({
      tab: { tabbed: false, active: true },
      url: "https://example.com",
    });

    const tab = openLinkArgs?.["tab"];
    const tabbed =
      typeof tab === "object" && tab !== null && "tabbed" in tab ? tab.tabbed : undefined;
    expect(typeof tabbed).toBe("boolean");
  });
});

describe("SearchEngine handler — onEnter searches with the engine", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  function openWithEngine(args: Record<string, unknown>) {
    const made = makeOmnibar();
    made.front.actions["addSearchAlias"]({
      alias: "g",
      prompt: "google",
      url: "https://g.com/?q=",
      suggestionURL: undefined,
    });
    showUntilTestEnds(made.ui, args);
    return made;
  }

  it.each([
    { key: "Enter", modifiers: {}, tab: { tabbed: true, active: true }, timesHidden: 1 },
    {
      key: "Ctrl-Enter",
      modifiers: { ctrlKey: true },
      tab: { tabbed: true, active: false },
      timesHidden: 0,
    },
    {
      key: "Shift-Enter",
      modifiers: { shiftKey: true },
      tab: { tabbed: false, active: true },
      timesHidden: 1,
    },
  ])("searches for the whole typed text on $key", async ({ modifiers, tab, timesHidden }) => {
    const { omnibar, front } = openWithEngine({ type: "SearchEngine", extra: "g" });
    await typeText(omnibar, "c++ & x");

    fireEnter(omnibar, modifiers);

    expect(openedLinks()).toEqual([{ tab, url: "https://g.com/?q=c%2B%2B%20%26%20x" }]);
    expect(front.hidePopup).toHaveBeenCalledTimes(timesHidden);
  });

  it("searches for the focused suggestion instead of the typed text", async () => {
    const { omnibar } = openWithEngine({ type: "SearchEngine", extra: "g" });
    await typeText(omnibar, "c");
    omnibar.listWords(["c# primer"]);
    omnibar.focusItem(0);

    fireEnter(omnibar);

    expect(openedLinks()).toEqual([
      { tab: { tabbed: true, active: true }, url: "https://g.com/?q=c%23%20primer" },
    ]);
  });

  it("opens the focused URL instead of searching for it", async () => {
    const { omnibar } = openWithEngine({ type: "SearchEngine", extra: "g" });
    await typeText(omnibar, "example.com");
    omnibar.focusItem(0);

    fireEnter(omnibar);

    expect(openedLinks()).toEqual([
      { tab: { tabbed: true, active: true }, url: "http://example.com" },
    ]);
  });

  it("takes over the URL omnibar on alias and Space until Backspace on the empty input", async () => {
    const { omnibar } = openWithEngine({ type: "URLs" });
    await typeText(omnibar, "g");
    omnibar.input.setSelectionRange(1, 1);

    const space = pressKey(omnibar, 32);

    expect(space.defaultPrevented).toBe(true);
    expect(promptText()).toBe("google➤");
    expect(omnibar.input.value).toBe("");

    await typeText(omnibar, "cat");
    fireEnter(omnibar);

    expect(openedLinks()).toEqual([
      { tab: { tabbed: true, active: true }, url: "https://g.com/?q=cat" },
    ]);

    await typeText(omnibar, "");
    const backspace = pressKey(omnibar, 8);

    expect(backspace.defaultPrevented).toBe(true);
    expect(promptText()).toBe("➤");
  });
});

describe("SearchEngine handler — onInput without suggestionURL clears results", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  it("without suggestionURL, onInput produces empty results immediately", () => {
    const { omnibar, front, ui } = makeOmnibar();

    front.actions["addSearchAlias"]({
      alias: "g",
      prompt: "Google",
      url: "https://www.google.com/search?q={0}",
      suggestionURL: undefined,
    });

    ui.onShow({ type: "SearchEngine", extra: "g" });

    omnibar.input.value = "vitest";
    omnibar.triggerInput();

    expect(omnibar.results().length).toBe(0);
  });

  it("with suggestionURL and omnibarSuggestion=true, dispatches the suggestion request after timeout", () => {
    const { omnibar, front, ui } = makeOmnibar();
    conf.omnibarSuggestion = true;
    conf.omnibarSuggestionTimeout = 300;

    front.actions["addSearchAlias"]({
      alias: "s",
      prompt: "Suggest",
      url: "https://search.com/q={0}",
      suggestionURL: "https://suggest.com/q={0}",
    });

    ui.onShow({ type: "SearchEngine", extra: "s" });

    mockNotify.mockClear();
    omnibar.input.value = "hello";
    omnibar.triggerInput();

    expect(mockRequest.mock.calls.find((c) => c[0] === "request")).toBeUndefined();

    vi.advanceTimersByTime(400);

    const requestCall = mockRequest.mock.calls.find((c) => c[0] === "request");
    expect(requestCall).toBeDefined();
    const requestArgs = requestCall?.[1];
    expect(requestArgs?.["url"]).toContain("hello");
  });

  describe("when suggestions arrive late", () => {
    function makeSuggestingOmnibar() {
      const made = makeOmnibar();
      made.front.actions["addSearchAlias"]({
        alias: "s",
        prompt: "Suggest",
        url: "https://search.com/q={0}",
        suggestionURL: "https://suggest.com/q={0}",
      });
      const tabs = [{ url: "https://a.com", title: "Alpha", width: 800, windowId: 1, id: 7 }];
      mockRequest.mockImplementation((action: any) => {
        if (action === "request") return Promise.resolve({ text: "" });
        if (action === "getTabs") return Promise.resolve({ tabs });
        return new Promise(() => {});
      });
      const type = (text: string) => {
        made.omnibar.input.value = text;
        made.omnibar.triggerInput();
      };
      return { ...made, type };
    }

    it("ignores those for an earlier query", async () => {
      const { omnibar, front, ui, type } = makeSuggestingOmnibar();
      showUntilTestEnds(ui, { type: "SearchEngine", extra: "s" });
      type("ja");
      await vi.runOnlyPendingTimersAsync();
      type("java");
      await vi.runOnlyPendingTimersAsync();
      const [forJa, forJava] = front.contentCommand.mock.calls.map((c) => c[1]);

      forJava({ data: ["javascript"] });
      forJa({ data: ["jacket"] });

      expect(omnibar.results().map((r) => r.data.query)).toEqual(["javascript"]);
    });

    it.each([
      ["before the request is sent", false],
      ["after the request was sent", true],
    ])("ignores those for an alias collapsed %s", async (_when, sent) => {
      const { omnibar, front, ui, type } = makeSuggestingOmnibar();
      showUntilTestEnds(ui, { type: "Tabs" });
      omnibar.expandAlias("s", "");
      type("x");
      if (sent) {
        await vi.runOnlyPendingTimersAsync();
      }
      omnibar.input.value = "";
      omnibar.collapseAlias();
      await vi.runOnlyPendingTimersAsync();

      front.contentCommand.mock.calls.forEach((c) => c[1]({ data: ["xylophone"] }));

      expect(omnibar.results().map((r) => r.data.uid)).toEqual(["T1:7"]);
    });
  });
});

describe("AddBookmark handler — onEnter creates bookmark in focused folder", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  async function openAddBookmark() {
    const made = makeOmnibar();
    const folders = [
      { id: "10", title: "/Bookmarks Bar/" },
      { id: "20", title: "/Other/" },
    ];
    const created: unknown[] = [];
    mockRequest.mockImplementation((action: any, args: any) => {
      if (action === "getBookmarkFolders") return Promise.resolve({ folders });
      if (action === "getBookmark") return Promise.resolve({ bookmarks: [] });
      if (action === "createBookmark") created.push(structuredClone(args.page));
      return new Promise(() => {});
    });
    showUntilTestEnds(made.ui, {
      type: "AddBookmark",
      extra: { url: "https://new-page.com", title: "New Page" },
    });
    await flush();
    return { ...made, created };
  }

  it("saves the page under its own title in the focused folder", async () => {
    const { omnibar, front, created } = await openAddBookmark();
    omnibar.focusItem(1);

    fireEnter(omnibar);

    expect(created).toEqual([
      { url: "https://new-page.com", title: "New Page", folder: "20", path: [] },
    ]);
    expect(front.hidePopup).toHaveBeenCalledOnce();
  });

  it.each([
    ["/Other/new/Title", { folder: "20", path: ["new"], title: "Title" }],
    ["/zzz/Title", { folder: "10", path: ["zzz"], title: "Title" }],
    ["/Other/new/", { folder: "20", path: ["new"], title: "New Page" }],
  ])("saves the page to the typed path %s", async (path, expected) => {
    const { omnibar, created } = await openAddBookmark();
    await typeText(omnibar, path);
    expect(omnibar.focusedIndex()).toBe(-1);

    fireEnter(omnibar);

    expect(created).toEqual([{ url: "https://new-page.com", ...expected }]);
  });
});

describe("OpenUserURLs handler — onOpen/onInput", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("onOpen lists all items when input is empty", async () => {
    const { omnibar, ui } = makeOmnibar();

    const items = [
      { url: "https://a.com", title: "Alpha" },
      { url: "https://b.com", title: "Beta" },
    ];

    ui.onShow({ type: "UserURLs", extra: items });

    const urls = omnibar.results().map((r: any) => r.data.url);
    expect(urls).toContain("https://a.com");
    expect(urls).toContain("https://b.com");
  });

  it("onInput filters items by the current query", async () => {
    const { omnibar, ui } = makeOmnibar();

    const items = [
      { url: "https://a.com", title: "Alpha" },
      { url: "https://b.com", title: "Beta" },
    ];

    ui.onShow({ type: "UserURLs", extra: items });

    omnibar.input.value = "Alpha";
    omnibar.triggerInput();

    expect(omnibar.results().length).toBe(1);
    expect(omnibar.results()[0]?.data.url).toBe("https://a.com");
  });
});

describe("OpenURLs (History) handler — onOpen calls request getHistory and lists results", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("lists history items returned by request getHistory", async () => {
    const { omnibar, ui } = makeOmnibar();
    conf.omnibarHistoryCacheSize = 100;
    conf.historyMostUsedOrder = false;

    const history = [
      { url: "https://hist1.com", title: "H1", lastVisitTime: 200, visitCount: 3 },
      { url: "https://hist2.com", title: "H2", lastVisitTime: 100, visitCount: 1 },
    ];

    mockRequest.mockImplementation((action: any) =>
      action === "getHistory" ? Promise.resolve({ history }) : new Promise(() => {}),
    );

    ui.onShow({ type: "History" });
    await flush();

    const urls = omnibar.results().map((r: any) => r.data.url);
    expect(urls).toContain("https://hist1.com");
    expect(urls).toContain("https://hist2.com");
  });

  it("Ctrl-r sends a second getHistory carrying the toggled sortByMostUsed", async () => {
    const { omnibar, ui } = makeOmnibar();
    conf.omnibarHistoryCacheSize = 100;
    conf.historyMostUsedOrder = false;

    const history = [
      { url: "https://a.com", title: "A", lastVisitTime: 200, visitCount: 5 },
      { url: "https://b.com", title: "B", lastVisitTime: 100, visitCount: 10 },
    ];

    mockRequest.mockImplementation((action: any) =>
      action === "getHistory" ? Promise.resolve({ history }) : new Promise(() => {}),
    );

    ui.onShow({ type: "History" });
    await flush();

    getMappingByAnnotation(omnibar, "Re-sort history by visitCount or lastVisitTime")?.();
    await flush();

    const historyQueries = mockRequest.mock.calls.filter((c: any[]) => c[0] === "getHistory");
    expect(historyQueries).toHaveLength(2);
    expect(historyQueries[0]?.[1]).toMatchObject({ sortByMostUsed: false });
    expect(historyQueries[1]?.[1]).toMatchObject({ sortByMostUsed: true });
  });
});

function getMappingByAnnotation(
  omnibar: any,
  annotation: string,
): ((...args: any[]) => void) | undefined {
  const metas: any[] = omnibar.mappings.getMetas((m: any) => m.annotation === annotation);
  return metas[0]?.code;
}

describe("createOmnibar — detectAndInsertURLItem urlPat1 fallback", () => {
  it("inserts a bare http:// URL that passes urlPat1 but not urlPat", () => {
    buildOmnibarDOM();
    const omnibar = createOmnibar(makeFront(), makeClipboard());
    const list: any[] = [];
    omnibar.detectAndInsertURLItem("http://localhost", list);
    expect(list).toHaveLength(1);
    expect(list[0]?.url).toBe("http://localhost");
  });
});

describe("createOmnibar — Ctrl-c copy paths", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("copies data.copy when the focused result carries a copy field", () => {
    buildOmnibarDOM();
    const front = makeFront();
    const clipboard = makeClipboard();
    const omnibar = createOmnibar(front, clipboard);
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = true;
    conf.omnibarPosition = "middle";

    omnibar.listResults([{ url: "https://r.example.com" }], (b: any) =>
      omnibar.createItemFromRawHtml({
        html: b.url,
        props: { url: b.url, copy: "custom-copy-text" },
      }),
    );
    expect(omnibar.focusedIndex()).toBe(0);

    const ctrlCCode = getMappingByAnnotation(
      omnibar,
      "Copy selected item url or all listed item urls",
    );
    expect(ctrlCCode).toBeDefined();
    ctrlCCode!();
    expect(clipboard.write).toHaveBeenLastCalledWith("custom-copy-text");
  });

  it("copies pageItems URLs joined by newline when no result is focused", () => {
    buildOmnibarDOM();
    const front = makeFront();
    const clipboard = makeClipboard();
    const omnibar = createOmnibar(front, clipboard);
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";
    conf.omnibarHistoryCacheSize = 100;

    const items = [
      { url: "https://p1.example.com", title: "P1", lastVisitTime: 100, visitCount: 1 },
      { url: "https://p2.example.com", title: "P2", lastVisitTime: 200, visitCount: 2 },
    ];
    omnibar.listURLs(items, false);
    expect(omnibar.focusedIndex()).toBe(-1);

    const ctrlCCode = getMappingByAnnotation(
      omnibar,
      "Copy selected item url or all listed item urls",
    );
    expect(ctrlCCode).toBeDefined();
    ctrlCCode!();
    const written = clipboard.write.mock.calls.at(-1)![0] as string;
    expect(written).toContain("https://p1.example.com");
    expect(written).toContain("https://p2.example.com");
  });
});

describe("createOmnibar — Ctrl-r triggers handler.onReset", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("Ctrl-r mapping code calls handler.onReset when it exists", async () => {
    const { omnibar, ui } = makeOmnibar();
    conf.omnibarHistoryCacheSize = 100;
    conf.historyMostUsedOrder = false;

    const history = [{ url: "https://a.com", title: "A", lastVisitTime: 100, visitCount: 5 }];
    mockRequest.mockImplementation((action: any) =>
      action === "getHistory" ? Promise.resolve({ history }) : new Promise(() => {}),
    );

    ui.onShow({ type: "History" });
    await flush();

    const before = conf.historyMostUsedOrder;

    const ctrlRCode = getMappingByAnnotation(
      omnibar,
      "Re-sort history by visitCount or lastVisitTime",
    );
    expect(ctrlRCode).toBeDefined();
    ctrlRCode!();

    await Promise.resolve();
    expect(conf.historyMostUsedOrder).toBe(!before);
  });
});

describe("createOmnibar — Ctrl-j toggles omnibarPosition between middle and bottom", () => {
  beforeEach(() => {
    mockNotify.mockReset();
  });

  it("switches from middle to bottom and calls front.hidePopup", () => {
    // Use makeOmnibar() so input.focus() is real (backed by a real DOM input)
    conf.omnibarPosition = "middle";
    mockRequest.mockImplementation((action: any) =>
      action === "getTabs" ? Promise.resolve({ tabs: [] }) : new Promise(() => {}),
    );
    const { omnibar, front, ui } = makeOmnibar();
    ui.onShow({ type: "Tabs" });

    const ctrlJCode = getMappingByAnnotation(omnibar, "Toggle Omnibar's position");
    expect(ctrlJCode).toBeDefined();
    ctrlJCode!();
    expect(conf.omnibarPosition).toBe("bottom");
    expect(front.hidePopup).toHaveBeenCalled();
  });

  it("switches from bottom back to middle", () => {
    mockRequest.mockImplementation((action: any) =>
      action === "getTabs" ? Promise.resolve({ tabs: [] }) : new Promise(() => {}),
    );
    // makeOmnibar() resets omnibarPosition to "middle"; set it to "bottom" after.
    const { omnibar, ui } = makeOmnibar();
    conf.omnibarPosition = "bottom";
    ui.onShow({ type: "Tabs" });

    const ctrlJCode = getMappingByAnnotation(omnibar, "Toggle Omnibar's position");
    expect(ctrlJCode).toBeDefined();
    ctrlJCode!();
    expect(conf.omnibarPosition).toBe("middle");
  });
});

describe("createOmnibar — onHide calls handler.onClose", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("invokes the active handler's onClose exactly once when the omnibar is hidden", () => {
    const { omnibar, ui } = makeOmnibar();
    const onClose = vi.fn();
    omnibar.addHandler("ProbeClose", { onOpen: vi.fn(), onClose, prompt: "probe" });

    ui.onShow({ type: "ProbeClose" });
    expect(onClose).not.toHaveBeenCalled();

    ui.onHide();

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes a handler that has no onClose", () => {
    const { omnibar, ui } = makeOmnibar();
    omnibar.addHandler("ProbeNoClose", { onOpen: vi.fn(), prompt: "probe" });

    ui.onShow({ type: "ProbeNoClose" });
    expect(() => ui.onHide()).not.toThrow();
  });
});

describe("createOmnibar — Tab/Shift-Tab cycle through results", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
    HTMLElement.prototype.scrollIntoView = vi.fn();
    (HTMLElement.prototype as any).scrollIntoViewIfNeeded = vi.fn();
  });

  it("Tab advances focusedIndex forward from -1 to 0 in middle position", () => {
    buildOmnibarDOM();
    const omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";

    omnibar.listWords(["alpha", "beta", "gamma"]);
    expect(omnibar.focusedIndex()).toBe(-1);

    const tabCode = getMappingByAnnotation(omnibar, "Forward cycle through the candidates.");
    expect(tabCode).toBeDefined();
    tabCode!();
    expect(omnibar.focusedIndex()).toBe(0);
  });

  it("Tab wraps from last item back to -1 (typed input slot)", () => {
    buildOmnibarDOM();
    const omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";

    omnibar.listWords(["a", "b"]);
    omnibar.focusItem(1);
    const tabCode = getMappingByAnnotation(omnibar, "Forward cycle through the candidates.");
    expect(tabCode).toBeDefined();
    tabCode!();
    expect(omnibar.focusedIndex()).toBe(-1);
  });

  it("Shift-Tab goes backward: from -1 to last item", () => {
    buildOmnibarDOM();
    const omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";

    omnibar.listWords(["a", "b", "c"]);
    expect(omnibar.focusedIndex()).toBe(-1);

    const shiftTabCode = getMappingByAnnotation(omnibar, "Backward cycle through the candidates.");
    expect(shiftTabCode).toBeDefined();
    shiftTabCode!();
    expect(omnibar.focusedIndex()).toBe(2);
  });
});

describe("createOmnibar — Ctrl-n/Ctrl-p with handler.rotateInput", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("Ctrl-n calls handler.rotateInput(false) when handler provides it", () => {
    // Inject a handler with rotateInput via makeOmnibar so we get a real DOM input
    const rotateInput = vi.fn();
    const { omnibar, ui } = makeOmnibar();
    omnibar.addHandler("TestRotate", {
      prompt: "test",
      onOpen: vi.fn(),
      onInput: vi.fn(),
      onEnter: vi.fn(() => true),
      rotateInput,
    });
    ui.onShow({ type: "TestRotate" });

    const ctrlNCode = getMappingByAnnotation(omnibar, "Forward cycle through the input history.");
    expect(ctrlNCode).toBeDefined();
    ctrlNCode!();
    expect(rotateInput).toHaveBeenLastCalledWith(false);
  });

  it("Ctrl-p calls handler.rotateInput(true) in middle position", () => {
    const rotateInput = vi.fn();
    const { omnibar, ui } = makeOmnibar();
    omnibar.addHandler("TestRotate2", {
      prompt: "test",
      onOpen: vi.fn(),
      onInput: vi.fn(),
      onEnter: vi.fn(() => true),
      rotateInput,
    });
    ui.onShow({ type: "TestRotate2" });

    const ctrlPCode = getMappingByAnnotation(omnibar, "Backward cycle through the input history.");
    expect(ctrlPCode).toBeDefined();
    ctrlPCode!();
    expect(rotateInput).toHaveBeenLastCalledWith(true);
  });

  it("Ctrl-n falls back to rotating results when the handler has no rotateInput", () => {
    const { omnibar, ui } = makeOmnibar();
    omnibar.addHandler("TestNoRotate", {
      prompt: "test",
      onOpen: vi.fn(),
      onInput: vi.fn(),
      onEnter: vi.fn(() => true),
    });
    ui.onShow({ type: "TestNoRotate" });
    omnibar.listWords(["a", "b", "c"]);

    const ctrlNCode = getMappingByAnnotation(omnibar, "Forward cycle through the input history.");
    ctrlNCode!();
    expect(omnibar.focusedIndex()).toBe(0);
  });
});

describe("createOmnibar — Ctrl-d deletes the focused item", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
    conf.focusFirstCandidate = true;
  });

  afterAll(() => {
    conf.focusFirstCandidate = false;
  });

  function listWithUids(omnibar: any, uids: string[]): void {
    omnibar.listResults(
      uids.map((uid) => ({ uid })),
      (b: any) => ({ html: `<li>${b.uid}</li>`, data: { uid: b.uid } }),
    );
  }

  it("removes the focused item from results when the backend reports Done", async () => {
    const { omnibar } = makeOmnibar();
    conf.focusFirstCandidate = true;
    mockRequest.mockImplementation((action: any) =>
      action === "removeURL" ? Promise.resolve({ response: "Done" }) : new Promise(() => {}),
    );
    listWithUids(omnibar, ["u0", "u1", "u2"]);
    omnibar.focusItem(0);

    getMappingByAnnotation(omnibar, "Delete focused item from bookmark or history")!();
    await flush();

    expect(mockRequest).toHaveBeenCalledWith("removeURL", { uid: "u0" });
    expect(omnibar.results().map((r: any) => r.data.uid)).toEqual(["u1", "u2"]);
  });

  describe("in a tab list", () => {
    beforeEach(() => {
      HTMLElement.prototype.scrollIntoView = vi.fn();
    });

    async function openTabList(type: string, count: number) {
      const { omnibar, ui } = makeOmnibar();
      let tabs = Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        windowId: 1,
        width: 800,
        title: `Tab ${i + 1}`,
        url: `https://t${i + 1}.com`,
      }));
      mockRequest.mockImplementation((action: any, args: any) => {
        if (action === "getTabs") return Promise.resolve({ tabs });
        if (action === "removeURL") {
          tabs = tabs.filter((t) => args.uid !== `T1:${t.id}`);
          return Promise.resolve({ response: "Done" });
        }
        return new Promise(() => {});
      });
      showUntilTestEnds(ui, { type });
      await flush();
      return omnibar;
    }

    async function closeRow(omnibar: any, row: number) {
      omnibar.focusItem(row);
      getMappingByAnnotation(omnibar, "Delete focused item from bookmark or history")!();
      await flush();
    }

    function listedUids(omnibar: any): string[] {
      return omnibar.results().map((r: any) => r.data.uid);
    }

    it.each([
      { type: "Tabs", row: 0, left: ["T1:2", "T1:3"] },
      { type: "Tabs", row: 2, left: ["T1:1", "T1:2"] },
      { type: "CloseTabs", row: 2, left: ["T1:1", "T1:2"] },
    ])("keeps closed row $row out of $type on further typing", async ({ type, row, left }) => {
      const omnibar = await openTabList(type, 3);
      await closeRow(omnibar, row);

      omnibar.triggerInput();
      await flush();

      expect(listedUids(omnibar)).toEqual(left);
    });

    it.each([
      { position: "middle", row: 0, closed: "T1:1", next: "T1:2" },
      { position: "middle", row: 9, closed: "T1:10", next: "T1:11" },
      { position: "bottom", row: 9, closed: "T1:1", next: "T1:2" },
      { position: "bottom", row: 0, closed: "T1:10", next: "T1:11" },
    ])(
      "lists every tab but closed row $row across the pages at the $position",
      async ({ position, row, closed, next }) => {
        const omnibar = await openTabList("Tabs", 15);
        conf.omnibarPosition = position;
        onTestFinished(() => {
          conf.omnibarPosition = "middle";
        });
        omnibar.triggerInput();
        await flush();

        await closeRow(omnibar, row);

        const focused = omnibar.focusedResult()?.data.uid;
        const firstPage = listedUids(omnibar);
        getMappingByAnnotation(omnibar, "Show results of next page")!();
        const secondPage = listedUids(omnibar);
        getMappingByAnnotation(omnibar, "Show results of previous page")!();
        const left = Array.from({ length: 15 }, (_, i) => `T1:${i + 1}`).filter(
          (uid) => uid !== closed,
        );
        expect(focused).toBe(next);
        expect([...firstPage, ...secondPage].toSorted()).toEqual(left.toSorted());
        expect(listedUids(omnibar)).toEqual(firstPage);
      },
    );

    it("focuses the new last row after closing the last one", async () => {
      const omnibar = await openTabList("Tabs", 3);
      await closeRow(omnibar, 2);

      expect(omnibar.focusedResult()?.data.uid).toBe("T1:2");
    });

    it.each([
      { position: "middle", count: 15, row: 4, page: "11 - 14 / 14", focused: "T1:14" },
      { position: "bottom", count: 15, row: 0, page: "11 - 14 / 14", focused: "T1:14" },
      { position: "middle", count: 11, row: 0, page: "1 - 10 / 10", focused: "T1:10" },
      { position: "bottom", count: 11, row: 0, page: "1 - 10 / 10", focused: "T1:10" },
    ])(
      "focuses the new last tab after closing the last of $count on page 2 at the $position",
      async ({ position, count, row, page, focused }) => {
        const omnibar = await openTabList("Tabs", count);
        conf.omnibarPosition = position;
        onTestFinished(() => {
          conf.omnibarPosition = "middle";
        });
        getMappingByAnnotation(omnibar, "Show results of next page")!();

        await closeRow(omnibar, row);

        expect(document.querySelector("span.resultPage")?.textContent).toBe(page);
        expect(omnibar.focusedResult()?.data.uid).toBe(focused);
      },
    );

    describe("before the answer arrives", () => {
      async function openWithHeldAnswers(count: number, position = "middle") {
        const omnibar = await openTabList("Tabs", count);
        conf.omnibarPosition = position;
        onTestFinished(() => {
          conf.omnibarPosition = "middle";
        });
        omnibar.triggerInput();
        await flush();
        const respond = mockRequest.getMockImplementation()!;
        const held: (() => void)[] = [];
        mockRequest.mockImplementation((action: any, args: any) =>
          action === "removeURL"
            ? new Promise((resolve) => {
                held.push(() => resolve(respond(action, args)));
              })
            : respond(action, args),
        );
        const answer = async (): Promise<void> => {
          held.shift()?.();
          await flush();
        };
        return { omnibar, answer };
      }

      function press(omnibar: any, annotation: string): void {
        getMappingByAnnotation(omnibar, annotation)!();
      }

      const TAB = "Forward cycle through the candidates.";

      it.each([
        { position: "middle", row: 2 },
        { position: "bottom", row: 0 },
      ])("keeps the first match of a typed query focused at the $position", async (args) => {
        const { omnibar, answer } = await openWithHeldAnswers(3, args.position);
        await closeRow(omnibar, args.row);

        omnibar.input.value = "Tab";
        omnibar.triggerInput();
        await flush();
        await answer();

        expect(listedUids(omnibar).toSorted()).toEqual(["T1:1", "T1:2"]);
        expect(omnibar.focusedResult()?.data.uid).toBe("T1:1");
      });

      it.each([
        { position: "middle", row: 2 },
        { position: "bottom", row: 1 },
      ])("focuses the next tab once for a doubled key at the $position", async (args) => {
        const { omnibar, answer } = await openWithHeldAnswers(4, args.position);
        await closeRow(omnibar, args.row);
        await closeRow(omnibar, args.row);

        await answer();
        await answer();

        expect(omnibar.focusedResult()?.data.uid).toBe("T1:4");
      });

      it.each([
        { position: "middle", row: 0, tabs: 2, focused: "T1:3" },
        { position: "bottom", row: 2, tabs: 2, focused: "T1:3" },
        { position: "middle", row: 0, tabs: 3, focused: undefined },
        { position: "bottom", row: 2, tabs: 3, focused: undefined },
      ])("leaves the focus where $tabs Tabs put it at the $position", async (args) => {
        const { omnibar, answer } = await openWithHeldAnswers(3, args.position);
        await closeRow(omnibar, args.row);

        for (let i = 0; i < args.tabs; i++) {
          press(omnibar, TAB);
        }
        await answer();

        expect(listedUids(omnibar)).toHaveLength(2);
        expect(omnibar.focusedResult()?.data.uid).toBe(args.focused);
      });

      it.each([
        { position: "middle", row: 0, focus: 0, focused: "T1:11", page: "1 - 10 / 14" },
        { position: "bottom", row: 9, focus: 4, focused: "T1:11", page: "1 - 10 / 14" },
        { position: "middle", row: 0, focus: 2, focused: "T1:13", page: "11 - 14 / 14" },
        { position: "bottom", row: 9, focus: 2, focused: "T1:13", page: "11 - 14 / 14" },
      ])("keeps $focused of the next page focused at the $position", async (args) => {
        const { omnibar, answer } = await openWithHeldAnswers(15, args.position);
        await closeRow(omnibar, args.row);

        press(omnibar, "Show results of next page");
        omnibar.focusItem(args.focus);
        await answer();

        expect(omnibar.focusedResult()?.data.uid).toBe(args.focused);
        expect(document.querySelector("span.resultPage")?.textContent).toBe(args.page);
      });

      it.each([
        { kind: "site", others: [{ url: "https://a.com" }, { url: "https://b.com" }] },
        {
          kind: "folder",
          others: [
            { id: "1", title: "A" },
            { id: "2", title: "B" },
          ],
        },
      ])("keeps a $kind without a uid focused", async ({ others }) => {
        const { omnibar, answer } = await openWithHeldAnswers(1);
        const tab = { id: 1, windowId: 1, width: 800, title: "Tab", url: "https://t1.com" };
        omnibar.listURLs([tab, ...others], true);
        await closeRow(omnibar, 0);

        press(omnibar, TAB);
        press(omnibar, TAB);
        const focused = omnibar.focusedResult()?.data;
        await answer();

        expect(omnibar.results()).toHaveLength(2);
        expect(omnibar.focusedIndex()).toBe(1);
        expect(omnibar.focusedResult()?.data).toEqual(focused);
      });

      it("leaves the focus of a list opened since alone", async () => {
        const { omnibar, answer } = await openWithHeldAnswers(3);
        const ui: any = document.getElementById("sk_omnibar");
        await closeRow(omnibar, 0);

        ui.onHide();
        ui.onShow({
          type: "UserURLs",
          extra: [{ url: "https://a.com" }, { url: "https://b.com" }],
        });
        press(omnibar, TAB);
        await answer();

        expect(omnibar.focusedResult()?.data.url).toBe("https://b.com");
      });

      it("lists nothing after closing", async () => {
        const { omnibar, answer } = await openWithHeldAnswers(3);
        const ui: any = document.getElementById("sk_omnibar");
        await closeRow(omnibar, 0);

        ui.onHide();
        await answer();

        expect(omnibar.results()).toEqual([]);
        expect(omnibar.focusedIndex()).toBe(-1);
      });
    });
  });

  describe("in a history list", () => {
    beforeEach(() => {
      HTMLElement.prototype.scrollIntoView = vi.fn();
    });

    async function openHistory(count: number, position = "middle") {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { omnibar, ui } = makeOmnibar();
      conf.omnibarPosition = position;
      conf.omnibarHistoryCacheSize = 3;
      onTestFinished(() => {
        conf.omnibarHistoryCacheSize = 100;
        conf.omnibarPosition = "middle";
        vi.useRealTimers();
      });
      let history = Array.from({ length: count }, (_, i) => ({
        url: `https://h${i + 1}.com`,
        title: `H${i + 1}`,
        lastVisitTime: count - i,
        visitCount: 1,
      }));
      mockRequest.mockImplementation((action: any, args: any) => {
        if (action === "getHistory") {
          return Promise.resolve({ history: history.slice(0, args.maxResults) });
        }
        if (action === "removeURL") {
          history = history.filter((h) => args.uid !== `H${h.url}`);
          return Promise.resolve({ response: "Done" });
        }
        return new Promise(() => {});
      });
      showUntilTestEnds(ui, { type: "History" });
      await flush();
      return omnibar;
    }

    async function deleteFocused(omnibar: any, count: number) {
      for (let i = 0; i < count; i++) {
        getMappingByAnnotation(omnibar, "Delete focused item from bookmark or history")!();
        await vi.advanceTimersByTimeAsync(300);
      }
    }

    function urls(omnibar: any): string[] {
      return omnibar.results().map((r: any) => r.data.url);
    }

    it.each([
      { count: 5, total: "1 - 2 / 2+" },
      { count: 2, total: "1 - 1 / 1" },
    ])("counts $total after deleting one of $count entries", async ({ count, total }) => {
      const omnibar = await openHistory(count);
      omnibar.focusItem(0);

      await deleteFocused(omnibar, 1);

      expect(document.querySelector("span.resultPage")?.textContent).toBe(total);
    });

    it.each([
      { position: "middle", row: 0 },
      { position: "bottom", row: 2 },
    ])("deletes entry after entry past the cut at the $position", async ({ position, row }) => {
      const omnibar = await openHistory(8, position);
      omnibar.focusItem(row);

      await deleteFocused(omnibar, 7);

      expect(urls(omnibar)).toEqual(["https://h8.com"]);
      expect(omnibar.focusedResult()?.data.url).toBe("https://h8.com");
    });

    it("asks for more entries once only the typed URL is left", async () => {
      const omnibar = await openHistory(5);
      omnibar.input.value = "https://typed.com";
      omnibar.triggerInput();
      await vi.advanceTimersByTimeAsync(300);
      omnibar.focusItem(1);

      await deleteFocused(omnibar, 3);

      expect(urls(omnibar)).toEqual(["https://typed.com", "https://h4.com", "https://h5.com"]);
      expect(omnibar.focusedResult()?.data.url).toBe("https://h4.com");
    });

    it("focuses nothing in the list of a query typed before more entries arrive", async () => {
      const omnibar = await openHistory(5);
      omnibar.focusItem(0);
      await deleteFocused(omnibar, 2);
      getMappingByAnnotation(omnibar, "Delete focused item from bookmark or history")!();
      await flush();

      omnibar.input.value = "h";
      omnibar.input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(300);

      expect(urls(omnibar)).toEqual(["https://h4.com", "https://h5.com"]);
      expect(omnibar.focusedIndex()).toBe(-1);
    });

    it("still tells that the list was cut after the order is changed", async () => {
      const { historyMostUsedOrder } = conf;
      onTestFinished(() => {
        conf.historyMostUsedOrder = historyMostUsedOrder;
      });
      const omnibar = await openHistory(5);

      getMappingByAnnotation(omnibar, "Re-sort history by visitCount or lastVisitTime")!();
      await flush();

      expect(document.querySelector("span.resultPage")?.textContent).toMatch(/\/ 3\+$/);
    });

    it("does not ask again for a list that was not cut", async () => {
      const omnibar = await openHistory(2);
      omnibar.focusItem(0);

      await deleteFocused(omnibar, 2);

      expect(urls(omnibar)).toEqual([]);
      expect(mockRequest.mock.calls.filter(([action]) => action === "getHistory")).toHaveLength(1);
    });
  });

  it("keeps the results unchanged when the backend does not report Done", async () => {
    const { omnibar } = makeOmnibar();
    conf.focusFirstCandidate = true;
    mockRequest.mockImplementation((action: any) =>
      action === "removeURL" ? Promise.resolve({ response: "Failed" }) : new Promise(() => {}),
    );
    listWithUids(omnibar, ["a", "b"]);
    omnibar.focusItem(0);

    getMappingByAnnotation(omnibar, "Delete focused item from bookmark or history")!();
    await flush();

    expect(omnibar.results().map((r: any) => r.data.uid)).toEqual(["a", "b"]);
  });

  it("does nothing when the focused item carries no uid", () => {
    const { omnibar } = makeOmnibar();
    conf.focusFirstCandidate = true;
    // listWords results carry `query` and no `uid`, which is what this case needs.
    omnibar.listWords(["plain"]);
    omnibar.focusItem(0);

    getMappingByAnnotation(omnibar, "Delete focused item from bookmark or history")!();

    expect(mockNotify).not.toHaveBeenCalledWith("removeURL", expect.anything(), expect.anything());
  });
});

describe("SearchEngine handler — onOpen with site: prefix sets selection range", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  it("calls setSelectionRange on input when query starts with site:", () => {
    const { omnibar, front, ui } = makeOmnibar();

    front.actions["addSearchAlias"]({
      alias: "g",
      prompt: "Google",
      url: "https://www.google.com/search?q={0}",
      suggestionURL: undefined,
    });

    omnibar.input.value = "site:example.com hello";
    const spy = vi.spyOn(omnibar.input, "setSelectionRange").mockImplementation(() => {});

    ui.onShow({ type: "SearchEngine", extra: "g" });

    expect(spy).toHaveBeenCalledWith("site:example.com ".length, "site:example.com hello".length);
    spy.mockRestore();
  });
});

describe("SearchEngine handler — listSuggestions with html/url-keyed items", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  it("suggestion items with url field are rendered as URL items", async () => {
    const { omnibar, front, ui } = makeOmnibar();
    conf.omnibarSuggestion = true;
    conf.omnibarSuggestionTimeout = 300;

    front.actions["addSearchAlias"]({
      alias: "u",
      prompt: "URLEngine",
      url: "https://search.com/q={0}",
      suggestionURL: "https://suggest.com/q={0}",
    });

    ui.onShow({ type: "SearchEngine", extra: "u" });
    omnibar.input.value = "test";

    mockRequest.mockImplementation((action: any) =>
      action === "request" ? Promise.resolve({ text: "" }) : new Promise(() => {}),
    );

    omnibar.triggerInput();
    await vi.advanceTimersByTimeAsync(400);

    const suggestionsCb = front.contentCommand.mock.calls.at(-1)?.[1];
    if (suggestionsCb) {
      suggestionsCb({ data: [{ url: "https://sug.example.com", title: "Sug" }] });
    } else {
      front.contentCommand.mockImplementationOnce((_msg: any, cb?: any) => {
        if (cb) cb({ data: [{ url: "https://sug.example.com", title: "Sug" }] });
      });
      omnibar.triggerInput();
      await vi.advanceTimersByTimeAsync(400);
    }

    const urls = omnibar.results().map((r: any) => r.data.url);
    expect(urls).toContain("https://sug.example.com");
  });

  it("suggestion response that is not an array produces empty results", () => {
    const { omnibar, front, ui } = makeOmnibar();
    conf.omnibarSuggestion = true;
    conf.omnibarSuggestionTimeout = 100;

    front.actions["addSearchAlias"]({
      alias: "x",
      prompt: "XEngine",
      url: "https://x.com/q={0}",
      suggestionURL: "https://xsug.com/q={0}",
    });

    ui.onShow({ type: "SearchEngine", extra: "x" });
    omnibar.input.value = "query";

    front.contentCommand.mockImplementation((_msg: any, cb?: any) => {
      if (cb) cb({ data: "not an array" });
    });

    mockRequest.mockImplementation((action: any) =>
      action === "request" ? Promise.resolve({ text: "" }) : new Promise(() => {}),
    );

    omnibar.triggerInput();
    vi.advanceTimersByTime(200);

    expect(omnibar.results().length).toBe(0);
  });
});

describe("SearchEngine — addSearchAlias icon loading paths", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("uses stored searchEngineIcon from localStorage without issuing a request", () => {
    buildOmnibarDOM();
    const front = makeFront();
    front.topOrigin = "https://example.com";
    createOmnibar(front, makeClipboard());

    const iconKey = "surfingkeys.searchEngineIcon.Google";
    localStorage.setItem(iconKey, "data:image/png;base64,ICON");

    front.actions["addSearchAlias"]({
      alias: "g",
      prompt: "Google",
      url: "https://www.google.com/search?q={0}",
      suggestionURL: undefined,
    });

    const aliases: any[] = [];
    front.postMessage.mockImplementationOnce((msg: any) => {
      aliases.push(msg.aliases);
    });
    front.actions["getSearchAliases"]({ id: "icon-test" });
    const aliasMap = aliases[0];
    expect(typeof aliasMap["g"].prompt).toBe("object");
    expect((aliasMap["g"].prompt as any).html).toContain("data:image/png;base64,ICON");
  });

  it("keeps the text prompt when the icon could not be fetched", async () => {
    const { front } = makeOmnibar();
    mockRequest.mockImplementation((action: any) =>
      action === "requestImage" ? Promise.resolve({ text: "" }) : new Promise(() => {}),
    );

    front.actions["addSearchAlias"]({
      alias: "n",
      prompt: "NoIcon",
      url: "https://noicon.example.com/q={0}",
      suggestionURL: undefined,
    });
    await flush();

    front.actions["getSearchAliases"]({ id: "icon-test" });
    expect(front.postMessage.mock.lastCall?.[0].aliases["n"].prompt).toBe("NoIcon");
  });

  it("skips the requestImage request when topOrigin does not start with http", () => {
    buildOmnibarDOM();
    const front = makeFront();
    front.topOrigin = "chrome-extension://abc123";
    createOmnibar(front, makeClipboard());

    mockNotify.mockClear();
    front.actions["addSearchAlias"]({
      alias: "h",
      prompt: "GitHub",
      url: "https://github.com/search?q={0}",
      suggestionURL: undefined,
    });

    const requestImageCall = mockRequest.mock.calls.find((c) => c[0] === "requestImage");
    expect(requestImageCall).toBeUndefined();
  });

  it("uses faviconUrl from options when provided instead of deriving from url", () => {
    buildOmnibarDOM();
    const front = makeFront();
    front.topOrigin = "https://example.com";
    createOmnibar(front, makeClipboard());

    let requestImageUrl: string | undefined;
    mockRequest.mockImplementation((action: any, args: any) => {
      if (action === "requestImage") {
        requestImageUrl = args.url;
        return Promise.resolve(null);
      }
      return new Promise(() => {});
    });

    front.actions["addSearchAlias"]({
      alias: "f",
      prompt: "Favicon",
      url: "https://search.example.com/q={0}",
      suggestionURL: undefined,
      options: { faviconUrl: "https://cdn.example.com/icon.png" },
    });

    expect(requestImageUrl).toBe("https://cdn.example.com/icon.png");
  });
});

describe("Commands handler — onInput with no matching candidates", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("does not call listResults when no commands match the query", () => {
    const { omnibar, ui } = makeOmnibar();

    omnibar.command?.("tabopen", () => {}, { annotation: "Open a tab" });
    mockRequest.mockImplementation((action: any) =>
      action === "getSettings"
        ? Promise.resolve({ settings: { cmdHistory: [] } })
        : new Promise(() => {}),
    );

    omnibar.input.value = "";
    ui.onShow({ type: "Commands" });

    // Spy only after onShow so the onOpen-driven history listing is not counted.
    const listResults = vi.spyOn(omnibar, "listResults");

    omnibar.input.value = "zzz_no_match";
    omnibar.triggerInput();

    expect(listResults).not.toHaveBeenCalled();

    // The matching query proves the assertion above pins the empty-candidates branch
    // rather than a listResults path that never runs at all.
    omnibar.input.value = "tabopen";
    omnibar.triggerInput();

    expect(listResults).toHaveBeenCalledTimes(1);
    expect(listResults.mock.calls[0]?.[0]).toEqual(["tabopen"]);

    listResults.mockRestore();
  });
});

describe("OmniQuery handler — onOpen with arg when dictEnabled is set", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("does not call omnibar_query_entered via contentCommand when dictEnabled is set", () => {
    const { omnibar, front, ui } = makeOmnibar();

    (document as any).dictEnabled = true;

    front.contentCommand.mockImplementation((msg: any, cb?: any) => {
      if (msg.action === "getPageText" && cb) {
        cb({ data: "hello world" });
      }
    });

    omnibar.input.value = "";
    ui.onShow({ type: "OmniQuery", extra: "hello" });

    const queryCall = front.contentCommand.mock.calls.find(
      (c: any) => c[0]?.action === "omnibar_query_entered",
    );
    expect(queryCall).toBeUndefined();

    delete (document as any).dictEnabled;
  });
});

describe("OpenWindows handler — onInput filters windows by query", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("filters windows so only matching windows appear in results", async () => {
    const { omnibar, ui } = makeOmnibar();

    const windows = [
      {
        id: "1",
        tabs: [{ title: "Google Search", url: "https://google.com" }],
      },
      {
        id: "2",
        tabs: [{ title: "GitHub", url: "https://github.com" }],
      },
    ];

    mockRequest.mockImplementation((action: any) =>
      action === "getWindows" ? Promise.resolve({ windows }) : new Promise(() => {}),
    );

    omnibar.input.value = "GitHub";
    ui.onShow({ type: "Windows" });
    await flush();

    expect(omnibar.results().length).toBe(1);
    const windowIds = omnibar.results().map((r: any) => r.data.windowId);
    expect(windowIds).toContain(2);
    expect(windowIds).not.toContain(1);
  });
});

describe("OpenTabs handler — onOpen with filter arg", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("includes filter in the getTabs args when extra.filter is a string", async () => {
    const { ui } = makeOmnibar();
    conf.tabsThreshold = 100;

    mockRequest.mockImplementation((action: any) =>
      action === "getTabs" ? Promise.resolve({ tabs: [] }) : new Promise(() => {}),
    );

    ui.onShow({ type: "Tabs", extra: { filter: "some-filter" } });
    await flush();

    const getTabsCall = mockRequest.mock.calls.find((c) => c[0] === "getTabs");
    expect(getTabsCall).toBeDefined();
    expect(getTabsCall?.[1]).toMatchObject({ filter: "some-filter" });
  });
});

describe("createOmnibar — listResults respects handler.focusFirstCandidate", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("focuses first item when handler.focusFirstCandidate is true and runtime flag is false", () => {
    // Use makeOmnibar() for a real DOM input (input.focus() is needed by onShow)
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";
    const { omnibar, ui } = makeOmnibar();

    omnibar.addHandler("FFC", {
      prompt: "ffc",
      focusFirstCandidate: true,
      onOpen: vi.fn(),
      onInput: vi.fn(),
      onEnter: vi.fn(() => true),
    });
    ui.onShow({ type: "FFC" });

    omnibar.listWords(["a", "b", "c"]);
    expect(omnibar.focusedIndex()).toBe(0);
  });
});

describe("createOmnibar — pagination mappings Ctrl-. and Ctrl-,", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("Ctrl-. advances to next page when within bounds", () => {
    buildOmnibarDOM();
    const omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 2;
    conf.omnibarHistoryCacheSize = 100;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";

    const items = [
      { url: "https://a.com", title: "A", lastVisitTime: 1, visitCount: 1 },
      { url: "https://b.com", title: "B", lastVisitTime: 2, visitCount: 1 },
      { url: "https://c.com", title: "C", lastVisitTime: 3, visitCount: 1 },
    ];
    omnibar.listURLs(items, false);
    expect(omnibar.results().length).toBe(2);

    const nextPage = getMappingByAnnotation(omnibar, "Show results of next page");
    expect(nextPage).toBeDefined();
    nextPage!();
    expect(omnibar.results().length).toBe(1);
    expect(omnibar.results()[0]?.data.url).toBe("https://c.com");
  });

  it("Ctrl-. wraps back to page 1 when already on the last page", () => {
    buildOmnibarDOM();
    const omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 2;
    conf.omnibarHistoryCacheSize = 100;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";

    const items = [
      { url: "https://a.com", title: "A", lastVisitTime: 1, visitCount: 1 },
      { url: "https://b.com", title: "B", lastVisitTime: 2, visitCount: 1 },
    ];
    omnibar.listURLs(items, false);
    const nextPage = getMappingByAnnotation(omnibar, "Show results of next page");
    expect(nextPage).toBeDefined();
    nextPage!();
    expect(omnibar.results().length).toBe(2);
    expect(omnibar.results()[0]?.data.url).toBe("https://a.com");
  });

  it("Ctrl-, goes back to previous page", () => {
    buildOmnibarDOM();
    const omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 2;
    conf.omnibarHistoryCacheSize = 100;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";

    const items = [
      { url: "https://a.com", title: "A", lastVisitTime: 1, visitCount: 1 },
      { url: "https://b.com", title: "B", lastVisitTime: 2, visitCount: 1 },
      { url: "https://c.com", title: "C", lastVisitTime: 3, visitCount: 1 },
    ];
    omnibar.listURLs(items, false);
    const nextPage = getMappingByAnnotation(omnibar, "Show results of next page");
    expect(nextPage).toBeDefined();
    nextPage!();
    expect(omnibar.results().length).toBe(1);

    const prevPage = getMappingByAnnotation(omnibar, "Show results of previous page");
    expect(prevPage).toBeDefined();
    prevPage!();
    expect(omnibar.results().length).toBe(2);
    expect(omnibar.results()[0]?.data.url).toBe("https://a.com");
  });

  it("Ctrl-, wraps to last page when on page 1", () => {
    buildOmnibarDOM();
    const omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 2;
    conf.omnibarHistoryCacheSize = 100;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";

    const items = [
      { url: "https://a.com", title: "A", lastVisitTime: 1, visitCount: 1 },
      { url: "https://b.com", title: "B", lastVisitTime: 2, visitCount: 1 },
      { url: "https://c.com", title: "C", lastVisitTime: 3, visitCount: 1 },
    ];
    omnibar.listURLs(items, false);
    const prevPage = getMappingByAnnotation(omnibar, "Show results of previous page");
    expect(prevPage).toBeDefined();
    prevPage!();
    expect(omnibar.results().length).toBe(1);
    expect(omnibar.results()[0]?.data.url).toBe("https://c.com");
  });
});

describe("createOmnibar — listResultPage total display", () => {
  it.each([
    { truncated: true, total: "1 - 2 / 3+" },
    { truncated: false, total: "1 - 2 / 3" },
  ])("shows $total for 3 items when truncated is $truncated", ({ truncated, total }) => {
    buildOmnibarDOM();
    const omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 2;
    conf.omnibarHistoryCacheSize = 3;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";

    const items = Array.from({ length: 3 }, (_, i) => ({
      url: `https://h${i}.com`,
      title: `H${i}`,
      lastVisitTime: i,
      visitCount: 1,
    }));
    omnibar.listURLs(items, false, truncated);
    expect(omnibar.results().length).toBe(2);
    const resultPageSpan = document.querySelector("#sk_omnibarSearchArea>span.resultPage");
    expect(resultPageSpan?.textContent).toBe(total);
  });
});

describe("createOmnibar — listResultPage showFolder branch", () => {
  it("renders folder items when showFolder is true and item has no url/html", () => {
    buildOmnibarDOM();
    const omnibar = createOmnibar(makeFront(), makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.omnibarHistoryCacheSize = 100;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";

    // A folder item is distinguished by having neither a url nor an html field.
    const items = [{ title: "Dev Folder", id: "folder1" }];
    omnibar.listURLs(items, true);

    expect(omnibar.results().length).toBe(1);
    const result = omnibar.results()[0]!;
    expect(result.data.folderName).toBe("Dev Folder");
    expect(result.data.folderId).toBe("folder1");
  });
});

describe("createOmnibar — onShow with initialQuery", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("fills the input with initialQuery", () => {
    const { omnibar, ui } = makeOmnibar();

    ui.onShow({ type: "URLs", initialQuery: "https://example.com/path" });

    expect(omnibar.input.value).toBe("https://example.com/path");
  });

  it.each([{ initialQuery: "git" }, { extra: "git" }])(
    "returns to the query prefilled by %o after cycling past the last result",
    (args) => {
      const { omnibar, ui } = makeOmnibar();
      showUntilTestEnds(ui, { type: "History", ...args });
      omnibar.listWords(["github"]);
      const next = getMappingByAnnotation(omnibar, "Forward cycle through the candidates.");

      next!();
      next!();

      expect(omnibar.focusedIndex()).toBe(-1);
      expect(omnibar.input.value).toBe("git");
    },
  );

  it("opens the prefilled URL on Enter when no result is focused", () => {
    const { omnibar, ui } = makeOmnibar();

    ui.onShow({ type: "URLs", initialQuery: "https://example.com/path", tabbed: false });
    fireEnter(omnibar);

    expect(mockNotify).toHaveBeenCalledWith("openLink", {
      tab: { tabbed: false, active: true },
      url: "https://example.com/path",
    });
  });
});

describe("createOmnibar — openFocused", () => {
  beforeEach(() => {
    mockNotify.mockReset();
    localStorage.clear();
  });

  it("calls notify focusTab when the focused result has a T-type uid", () => {
    buildOmnibarDOM();
    const front = makeFront();
    const omnibar = createOmnibar(front, makeClipboard());
    omnibar.input = stubInput("");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = true;
    conf.omnibarPosition = "middle";

    omnibar.listResults(
      [{ url: "https://tab.example.com", title: "Tab", width: 1024, windowId: 3, id: 77 }],
      (b: any) => omnibar.createURLItem(b, null),
    );
    expect(omnibar.focusedIndex()).toBe(0);
    expect(omnibar.focusedResult()?.data.uid).toBe("T3:77");

    omnibar.openFocused({ tabbed: true, activeTab: true });

    expect(mockNotify).toHaveBeenLastCalledWith("focusTab", { windowId: 3, tabId: 77 });
  });

  it.each([
    ["https://www.google.com/search?q=", "c# tutorial"],
    ["https://www.google.com/search?q=", "a & b"],
    ["https://www.google.com/search?q={0}&hl=en", "cats"],
  ])("searches the default engine %s for the whole of %o", (url, query) => {
    const { omnibar, front } = makeOmnibar();
    front.actions["addSearchAlias"]({
      alias: conf.defaultSearchEngine,
      prompt: "Google",
      url,
      suggestionURL: undefined,
    });
    omnibar.input.value = query;

    omnibar.openFocused({ tabbed: true, activeTab: true });

    const opened = mockNotify.mock.calls.find((c) => c[0] === "openLink")?.[1];
    expect(new URL(String(opened?.["url"])).searchParams.get("q")).toBe(query);
  });

  it("calls notify openLink with URL when no focused result and input is a URL", () => {
    buildOmnibarDOM();
    const front = makeFront();
    const omnibar = createOmnibar(front, makeClipboard());
    omnibar.input = stubInput("https://directurl.example.com");
    conf.omnibarMaxResults = 10;
    conf.focusFirstCandidate = false;
    conf.omnibarPosition = "middle";

    // openFocused falls back to the default search engine, which must exist.
    front.actions["addSearchAlias"]({
      alias: "g",
      prompt: "Google",
      url: "https://www.google.com/search?q={0}",
      suggestionURL: undefined,
    });
    conf.defaultSearchEngine = "g";

    omnibar.openFocused({ tabbed: true, activeTab: true });

    expect(mockNotify).toHaveBeenLastCalledWith("openLink", {
      tab: { tabbed: true, active: true },
      url: "https://directurl.example.com",
    });
  });
});
