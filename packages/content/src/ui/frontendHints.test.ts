/**
 * Kept apart from frontend.test.ts because that file stubs Solid's signals and rendering, while
 * hint labels and the find input live in elements Solid renders, and it keeps the labels between
 * two openings of a popup.
 */

import { conf } from "@sk/core/conf";
import { notify, request } from "@sk/messaging/runtime";
import { flush } from "@sk/test-support/helpers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./omnibar", () => ({
  default: vi.fn(() => ({ command: vi.fn(), mappings: { getWords: () => [] }, onShow: vi.fn() })),
}));

vi.mock("./command", () => ({ default: vi.fn() }));

vi.mock("@sk/messaging/runtime", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@sk/messaging/runtime")>();
  return { ...orig, notify: vi.fn(), request: vi.fn(() => new Promise(() => {})) };
});

document.body.innerHTML = `
  <style id="sk_theme"></style>
  <div id="sk_omnibar" style="display:none"></div>
  <div id="sk_status" style="display:none"></div>
  <div id="sk_usage" style="display:none"></div>
  <div id="sk_popup" style="display:none"></div>
  <div id="sk_tabs" style="display:none"></div>
  <div id="sk_banner" style="display:none"></div>
  <div id="sk_bubble" style="display:none">
    <div class="sk_bubble_content"></div>
    <div class="sk_arrow"></div>
  </div>
  <div id="sk_keystroke" style="display:none"></div>
`;

let Front: any;
let posted: Record<string, unknown>[];
let savedTabsThreshold: number;

beforeAll(async () => {
  const mod = await import("./frontend");
  Front = mod.default;
});

beforeEach(() => {
  vi.spyOn(window, "focus").mockImplementation(() => {});
  Front.actions["initFrontend"]({ origin: window.location.origin, winSize: [1280, 800] });
  posted = [];
  vi.spyOn(window, "postMessage").mockImplementation((message: any) => {
    posted.push(message.surfingkeysUiHostData);
  });
  savedTabsThreshold = conf.tabsThreshold;
});

afterEach(() => {
  Front.hidePopup();
  conf.tabsThreshold = savedTabsThreshold;
  vi.mocked(notify).mockClear();
  vi.mocked(request).mockReset();
  vi.restoreAllMocks();
});

function press(
  key: string,
  keyCode: number,
  { target = document.body, ctrlKey = false }: { target?: Element; ctrlKey?: boolean } = {},
): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, keyCode, ctrlKey, bubbles: true, cancelable: true }),
  );
}

const postedActions = (action: string): Record<string, unknown>[] =>
  posted.filter((message) => message["action"] === action);

const pointerEvents = (): unknown[] =>
  postedActions("setFrontFrame").map((message) => message["pointerEvents"]);

const isShown = (id: string): boolean => document.getElementById(id)!.style.display !== "none";

const hintsIn = (selector: string): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>(`${selector} .sk_tab_hint`));

describe("tab chooser hints", () => {
  afterEach(() => {
    Reflect.deleteProperty(document.getElementById("sk_omnibar")!, "onShow");
  });

  const openTabChooser = async (count = 20): Promise<void> => {
    vi.mocked(request).mockImplementation((): Promise<any> =>
      Promise.resolve({
        tabs: Array.from({ length: count }, (_, id) => ({
          id,
          windowId: 1,
          title: `tab ${id}`,
          url: `https://example.com/${id}`,
          active: id === 0,
        })),
      }),
    );
    Front.actions["chooseTab"]();
    await flush();
  };

  it("forgets a half-typed label once the chooser is closed", async () => {
    await openTabChooser();
    press("a", 65);
    press("Escape", 27);
    expect(document.getElementById("sk_tabs")!.style.display).toBe("none");

    await openTabChooser();
    const tabId = hintsIn("#sk_tabs").findIndex((hint) => hint.textContent === "D") + 1;
    expect(tabId).toBeGreaterThan(0);
    press("d", 68);

    expect(notify).toHaveBeenCalledWith("focusTab", { windowId: 1, tabId });
  });

  it("opens the Tabs omnibar instead when there are more tabs than the threshold", async () => {
    conf.tabsThreshold = 2;
    const onShow = vi.fn();
    Object.assign(document.getElementById("sk_omnibar")!, { onShow });

    await openTabChooser(2);
    expect(isShown("sk_tabs")).toBe(true);
    expect(onShow).not.toHaveBeenCalled();
    Front.hidePopup();

    await openTabChooser(3);
    expect(isShown("sk_tabs")).toBe(false);
    expect(isShown("sk_omnibar")).toBe(true);
    expect(onShow).toHaveBeenCalledExactlyOnceWith({ type: "Tabs" });
  });
});

describe("find bar", () => {
  const findInput = (): HTMLInputElement | null => document.querySelector("#sk_find");

  const openFindBar = async (text: string): Promise<HTMLInputElement> => {
    vi.mocked(request).mockResolvedValue({ settings: { findHistory: [] } });
    Front.actions["openFinder"]();
    await flush();
    const input = findInput()!;
    input.value = text;
    return input;
  };

  afterEach(() => {
    const input = findInput();
    if (input != null) {
      press("Escape", 27, { target: input });
    }
  });

  it.each([
    { keys: "Enter", ctrlKey: false, query: "foo" },
    { keys: "Ctrl-Enter", ctrlKey: true, query: String.raw`\bfoo\b` },
  ])("searches for $query on $keys", async ({ ctrlKey, query }) => {
    const input = await openFindBar("foo");

    press("Enter", 13, { target: input, ctrlKey });

    expect(postedActions("visualEnter")).toEqual([expect.objectContaining({ query })]);
    expect(notify).toHaveBeenCalledExactlyOnceWith("updateInputHistory", { find: query });
    expect(findInput()).toBeNull();
  });

  it("stays open on Enter while nothing is typed", async () => {
    const input = await openFindBar("");

    press("Enter", 13, { target: input });

    expect(postedActions("visualEnter")).toEqual([]);
    expect(findInput()).toBe(input);
  });

  it("clears the matches and gives the pointer back to the page on Escape", async () => {
    const input = await openFindBar("foo");

    press("Escape", 27, { target: input });

    expect(postedActions("visualClear")).toHaveLength(1);
    expect(postedActions("visualEnter")).toEqual([]);
    expect(findInput()).toBeNull();
    expect(pointerEvents()).toEqual(["all", "none"]);
  });
});

describe("confirmation dialog hints", () => {
  const labelOf = (button: string): string =>
    hintsIn("#sk_popup").find((hint) => hint.nextElementSibling?.textContent === button)!
      .textContent;

  it.each(["Ok", "Cancel"])("answers with the button whose label is typed: %s", (button) => {
    Front.actions["showDialog"]({ question: "Sure?" });
    expect(document.getElementById("sk_popup")!.textContent).toContain("Sure?");

    const label = labelOf(button);
    press(label.toLowerCase(), label.charCodeAt(0));

    expect(postedActions("dialogResponse")).toEqual([expect.objectContaining({ result: button })]);
    expect(isShown("sk_popup")).toBe(false);
  });

  it("closes without an answer and gives the pointer back to the page on Escape", () => {
    Front.actions["showDialog"]({ question: "Sure?" });

    press("Escape", 27);

    expect(isShown("sk_popup")).toBe(false);
    expect(postedActions("dialogResponse")).toEqual([]);
    expect(pointerEvents()).toEqual(["all", "none"]);
  });

  it("shows both labels again when the same question is repeated", () => {
    const ask = (): void => Front.actions["showDialog"]({ question: "Repeat 50 times?" });
    const visibleLabels = (): (string | null)[] =>
      hintsIn("#sk_popup")
        .filter((hint) => hint.style.opacity !== "0")
        .map((hint) => hint.textContent);

    ask();
    const labels = visibleLabels();
    expect(labels).toHaveLength(2);
    press(labels[1]!.toLowerCase(), labels[1]!.charCodeAt(0));
    expect(document.getElementById("sk_popup")!.style.display).toBe("none");

    ask();

    expect(visibleLabels()).toEqual(labels);
  });
});
