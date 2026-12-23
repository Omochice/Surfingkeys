import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import CursorPrompt from "./cursorPrompt";
import type { EngineEnv } from "./engineEnv";
import KeyboardUtils from "./keyboardUtils";
import { ModeHandle, getCurrentMode, initModeHub } from "./mode";

const renderer = (choice: string) => `<div class="item">${choice}</div>`;
const picker = (el: Element) => el.textContent ?? "";
const matches = (c: string, query: string) => c.includes(query);

describe("CursorPrompt constructor", () => {
  it("creates a div element with class sk_cursor_prompt", () => {
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    expect(cp.element.tagName).toBe("DIV");
    expect(cp.element.classList.contains("sk_cursor_prompt")).toBe(true);
  });
});

// jsdom has no layout engine, so scrollIntoView, getBoundingClientRect and getClientRects, which
// activate() reaches through its render path, are not functional.
function stubLayout(): () => void {
  const origGetBCR = Element.prototype.getBoundingClientRect;
  const origScrollIntoView = Element.prototype.scrollIntoView;
  const rect = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 } as DOMRect;
  Element.prototype.getBoundingClientRect = () => rect;
  Element.prototype.scrollIntoView = () => {};
  Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
  return () => {
    Element.prototype.getBoundingClientRect = origGetBCR;
    Element.prototype.scrollIntoView = origScrollIntoView;
    Reflect.deleteProperty(Range.prototype, "getClientRects");
  };
}

describe("CursorPrompt activate (native input)", () => {
  let input: HTMLInputElement;
  let restoreLayout: () => void;

  beforeEach(() => {
    document.body.replaceChildren();
    input = document.createElement("input");
    document.body.appendChild(input);
    restoreLayout = stubLayout();
  });

  afterEach(() => {
    restoreLayout();
    document.body.replaceChildren();
  });

  it("detects a native input (has selectionStart + value)", () => {
    input.value = "@foo";
    input.setSelectionRange(4, 4);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.activate(input, { data: ["foo", "bar"] });
    expect(cp.isNativeInput).toBe(true);
    cp.close();
  });

  it("records the activator character from position matchStart-1", () => {
    input.value = "hello@";
    input.setSelectionRange(6, 6);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.activate(input, { data: ["world"] });
    expect(cp.activator).toBe("@");
    cp.close();
  });

  it("uses provided data immediately (no fetcher call needed)", () => {
    const fetcher = vi.fn(async () => []);
    input.value = "x@";
    input.setSelectionRange(2, 2);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher });
    cp.activate(input, { data: ["apple", "apricot", "banana"] });
    expect(fetcher).not.toHaveBeenCalled();
    cp.close();
  });

  it("calls fetcher when no data is provided at activation time", async () => {
    const fetcher = vi.fn(async () => ["fetched"]);
    input.value = "x@";
    input.setSelectionRange(2, 2);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher });
    cp.activate(input);
    expect(fetcher).toHaveBeenCalledOnce();
    cp.close();
  });

  it("stores fetcher results on the instance after resolution", async () => {
    let resolve!: (v: string[]) => void;
    const fetcherPromise = new Promise<string[]>((r) => {
      resolve = r;
    });
    const fetcher = vi.fn(() => fetcherPromise);
    input.value = "x@";
    input.setSelectionRange(2, 2);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher });
    cp.activate(input);
    expect(cp.data).toBeUndefined();
    resolve(["resolved_item"]);
    await fetcherPromise;
    await Promise.resolve();
    expect(cp.data).toEqual(["resolved_item"]);
    cp.close();
  });

  it("closes the prompt when the fetcher rejects, leaving data unset so a later activation retries", async () => {
    let reject!: (reason: unknown) => void;
    const fetcherPromise = new Promise<string[]>((_resolve, r) => {
      reject = r;
    });
    const fetcher = vi.fn(() => fetcherPromise);
    input.value = "x@";
    input.setSelectionRange(2, 2);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher });
    const closeSpy = vi.spyOn(cp, "close");

    cp.activate(input);
    reject(new Error("network error"));
    await fetcherPromise.catch(() => {});
    await Promise.resolve();

    expect(closeSpy).toHaveBeenCalled();
    expect(cp.data).toBeUndefined();

    cp.activate(input);
    expect(fetcher).toHaveBeenCalledTimes(2);
    cp.close();
  });

  it("does not throw from onKeyUp when the fetcher has not resolved yet", () => {
    const fetcher = vi.fn(() => new Promise<string[]>(() => {}));
    input.value = "x@";
    input.setSelectionRange(2, 2);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher });
    cp.activate(input);

    input.value = "x@e";
    input.setSelectionRange(3, 3);

    expect(() => cp.onKeyUp()).not.toThrow();
    cp.close();
  });

  it("positions the candidates when the field holds HTML-like text after the caret", () => {
    input.value = "a <b> tag : tail";
    input.setSelectionRange(11, 11);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.activate(input, { data: ["smile"], threshold: 2 });

    input.value = "a <b> tag :sm tail";
    input.setSelectionRange(13, 13);
    cp.onKeyUp();

    expect(cp.element.style.position).toBe("fixed");
    cp.close();
  });
});

describe("CursorPrompt onEnter (native input)", () => {
  let input: HTMLInputElement;

  beforeEach(() => {
    document.body.replaceChildren();
    input = document.createElement("input");
    document.body.appendChild(input);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("inserts the picked value into the input at the match position", () => {
    input.value = "hello ";
    input.setSelectionRange(6, 6);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    // The state below is set directly to bypass the render path, which needs layout.
    cp.insertOffset = 0;
    cp.isNativeInput = true;
    cp.parentElement = input as unknown as HTMLElement;
    cp.matchStart = 6;

    const item = document.createElement("div");
    item.className = "selected";
    item.textContent = "world";
    cp.element.appendChild(item);

    cp.onEnter();

    expect(input.value).toBe("hello world");
    expect(input.selectionStart).toBe(6 + "world".length);
  });

  it("replaces the mid-word partial with the chosen candidate", () => {
    input.value = "say @fo";
    input.setSelectionRange(7, 7);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.isNativeInput = true;
    cp.parentElement = input as unknown as HTMLElement;
    cp.matchStart = 5;
    cp.insertOffset = 0;

    const item = document.createElement("div");
    item.className = "selected";
    item.textContent = "foobar";
    cp.element.appendChild(item);

    cp.onEnter();

    expect(input.value).toBe("say @foobar");
  });

  it("reports the inserted candidate to the page", () => {
    input.value = "say @fo";
    input.setSelectionRange(7, 7);
    const seen: string[] = [];
    input.addEventListener("input", () => seen.push(input.value));
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.isNativeInput = true;
    cp.parentElement = input;
    cp.matchStart = 5;

    const item = document.createElement("div");
    item.className = "selected";
    item.textContent = "foobar";
    cp.element.appendChild(item);

    cp.onEnter();

    expect(seen).toEqual(["say @foobar"]);
  });

  it("resets matchStart to -1 after enter", () => {
    input.value = "@x";
    input.setSelectionRange(2, 2);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.isNativeInput = true;
    cp.parentElement = input as unknown as HTMLElement;
    cp.matchStart = 1;
    cp.insertOffset = 0;

    const item = document.createElement("div");
    item.className = "selected";
    item.textContent = "xyz";
    cp.element.appendChild(item);

    cp.onEnter();
    expect(cp.matchStart).toBe(-1);
  });
});

describe("CursorPrompt onEnter (contenteditable)", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("reports the inserted candidate to the page", () => {
    const host = document.createElement("div");
    const text = document.createTextNode("say @fo");
    host.append(text);
    document.body.append(host);
    document.getSelection()!.setPosition(text, 7);
    const seen: (string | null)[] = [];
    host.addEventListener("input", () => seen.push(host.textContent));
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.parentElement = host;
    cp.matchStart = 5;

    const item = document.createElement("div");
    item.className = "selected";
    item.textContent = "foobar";
    cp.element.appendChild(item);

    cp.onEnter();

    expect(seen).toEqual(["say @foobar"]);
  });
});

describe("CursorPrompt close", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("removes the candidates when the mode below the prompt exits", () => {
    const restoreLayout = stubLayout();
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.value = ":";
    const below = new ModeHandle("Below");
    below.enter();
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.activate(input, { data: ["apple"] });
    expect(cp.element.isConnected).toBe(true);

    below.exit();

    expect(cp.element.isConnected).toBe(false);
    restoreLayout();
  });

  it("removes the prompt element from the DOM", () => {
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    document.body.appendChild(cp.element);
    expect(document.body.contains(cp.element)).toBe(true);
    cp.close();
    expect(document.body.contains(cp.element)).toBe(false);
  });
});

describe("CursorPrompt rotate", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("moves the selected class to the next item on forward rotation", () => {
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    const a = document.createElement("div");
    a.className = "selected";
    a.textContent = "alpha";
    const b = document.createElement("div");
    b.textContent = "beta";
    cp.element.append(a, b);

    cp.rotate(false);

    expect(a.classList.contains("selected")).toBe(false);
    expect(b.classList.contains("selected")).toBe(true);
  });

  it("wraps around from last to first on forward rotation", () => {
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    const a = document.createElement("div");
    a.textContent = "alpha";
    const b = document.createElement("div");
    b.className = "selected";
    b.textContent = "beta";
    cp.element.append(a, b);

    cp.rotate(false);

    expect(b.classList.contains("selected")).toBe(false);
    expect(a.classList.contains("selected")).toBe(true);
  });

  it("moves selection backward on backward rotation", () => {
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    const a = document.createElement("div");
    a.textContent = "alpha";
    const b = document.createElement("div");
    b.className = "selected";
    b.textContent = "beta";
    cp.element.append(a, b);

    cp.rotate(true);

    expect(b.classList.contains("selected")).toBe(false);
    expect(a.classList.contains("selected")).toBe(true);
  });

  it("wraps around from first to last on backward rotation", () => {
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    const a = document.createElement("div");
    a.className = "selected";
    a.textContent = "alpha";
    const b = document.createElement("div");
    b.textContent = "beta";
    cp.element.append(a, b);

    cp.rotate(true);

    expect(a.classList.contains("selected")).toBe(false);
    expect(b.classList.contains("selected")).toBe(true);
  });

  it("keeps the chosen candidate when Tab and then Shift are released", () => {
    const restoreLayout = stubLayout();
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.value = ":";
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.activate(input, { data: ["apple", "apricot", "grape"], threshold: 2 });
    input.value = ":ap";
    cp.onKeyUp();
    cp.rotate(true);

    cp.onKeyUp();
    cp.onKeyUp();

    expect(cp.element.querySelector(".selected")?.textContent).toBe("grape");
    cp.close();
    restoreLayout();
  });

  it("calls onEnter immediately when only one item exists", () => {
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    const input = document.createElement("input");
    document.body.appendChild(input);
    cp.isNativeInput = true;
    cp.parentElement = input as unknown as HTMLElement;
    cp.matchStart = 0;
    cp.insertOffset = 0;

    const item = document.createElement("div");
    item.className = "selected";
    item.textContent = "solo";
    cp.element.appendChild(item);

    cp.rotate(false);

    expect(cp.matchStart).toBe(-1);
  });
});

describe("CursorPrompt onKeyUp", () => {
  let input: HTMLInputElement;

  beforeEach(() => {
    document.body.replaceChildren();
    input = document.createElement("input");
    document.body.appendChild(input);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("removes the element when the cursor retreats before matchStart", () => {
    input.value = "@foo";
    input.setSelectionRange(2, 2);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.isNativeInput = true;
    cp.parentElement = input as unknown as HTMLElement;
    cp.matchStart = 4;
    cp.activator = "@";
    document.body.appendChild(cp.element);

    cp.onKeyUp();

    expect(document.body.contains(cp.element)).toBe(false);
  });

  it("removes the element when the activator character is no longer present", () => {
    input.value = "Xfoo";
    input.setSelectionRange(4, 4);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.isNativeInput = true;
    cp.parentElement = input as unknown as HTMLElement;
    cp.matchStart = 1;
    cp.activator = "@";
    document.body.appendChild(cp.element);

    cp.onKeyUp();

    expect(document.body.contains(cp.element)).toBe(false);
  });

  it("ends the prompt when a contenteditable is emptied", () => {
    const restoreLayout = stubLayout();
    const host = document.createElement("div");
    const text = document.createTextNode(":");
    host.append(text);
    document.body.append(host);
    document.getSelection()!.setPosition(text, 1);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.activate(host, { data: ["apple"], threshold: 2 });
    text.data = ":ap";
    document.getSelection()!.setPosition(text, 3);
    cp.onKeyUp();
    expect(cp.element.isConnected).toBe(true);

    host.replaceChildren();
    document.getSelection()!.setPosition(host, 0);
    cp.onKeyUp();

    expect(cp.element.isConnected).toBe(false);
    expect(getCurrentMode()).not.toBe(cp.mode);
    restoreLayout();
  });

  it("does nothing when matchStart is -1 (prompt is inactive)", () => {
    input.value = "hello";
    input.setSelectionRange(5, 5);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.isNativeInput = true;
    cp.parentElement = input as unknown as HTMLElement;
    cp.matchStart = -1;
    document.body.appendChild(cp.element);

    cp.onKeyUp();

    expect(document.body.contains(cp.element)).toBe(true);
    cp.close();
  });
});

describe("CursorPrompt insertOffset", () => {
  let restoreLayout: () => void;

  beforeEach(() => {
    restoreLayout = stubLayout();
  });

  afterEach(() => {
    restoreLayout();
    document.body.replaceChildren();
  });

  it("shifts the insertion point left by insertOffset when entering a choice", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.value = "@foo";
    input.setSelectionRange(4, 4);

    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.isNativeInput = true;
    cp.parentElement = input as unknown as HTMLElement;
    cp.matchStart = 1;
    cp.insertOffset = -1;

    const item = document.createElement("div");
    item.className = "selected";
    item.textContent = "bar";
    cp.element.appendChild(item);

    cp.onEnter();

    expect(input.value).toBe("bar");
  });

  it("puts the caret right after a choice inserted before other text", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.value = "a :";
    input.setSelectionRange(3, 3);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.activate(input, { data: ["smile"], threshold: 2, insertOffset: -1 });
    input.value = "a :sm b";
    input.setSelectionRange(5, 5);
    cp.onKeyUp();

    cp.onEnter();

    expect(input.value).toBe("a smile b");
    expect(input.selectionStart).toBe("a smile".length);
  });

  it("closes the prompt after inserting at the end of a contenteditable", () => {
    const host = document.createElement("div");
    const text = document.createTextNode("a :");
    host.append(text);
    document.body.append(host);
    document.getSelection()!.setPosition(text, 3);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.activate(host, { data: ["smile"], threshold: 2, insertOffset: -1 });
    text.data = "a :sm";
    document.getSelection()!.setPosition(text, 5);
    cp.onKeyUp();

    cp.onEnter();

    expect(text.data).toBe("a smile");
    expect(document.getSelection()!.focusOffset).toBe("a smile".length);
    expect(cp.element.isConnected).toBe(false);
    expect(getCurrentMode()).not.toBe(cp.mode);
  });
});

describe("CursorPrompt keys while no candidate is shown", () => {
  const env: EngineEnv = {
    notify: () => {},
    isInUIFrame: () => false,
    reportIssue: () => {},
    tabOpenLink: () => {},
    getExtensionURL: (path: string) => path,
    log: () => {},
    surfingkeys: undefined,
  };
  let input: HTMLInputElement;
  let restoreLayout: () => void;
  let errors: unknown[];
  const recordError = (e: ErrorEvent) => {
    errors.push(e.error);
    e.preventDefault();
  };

  beforeEach(() => {
    initModeHub(env);
    document.body.replaceChildren();
    input = document.createElement("input");
    document.body.appendChild(input);
    restoreLayout = stubLayout();
    errors = [];
    window.addEventListener("error", recordError);
  });

  afterEach(() => {
    window.removeEventListener("error", recordError);
    restoreLayout();
    document.body.replaceChildren();
  });

  function activateAfter(text: string): CursorPrompt<string> {
    input.value = text;
    input.setSelectionRange(text.length, text.length);
    const cp = new CursorPrompt({ renderer, picker, matches, fetcher: async () => [] });
    cp.activate(input, { data: ["apple", "apricot"], threshold: 2 });
    return cp;
  }

  function typeTo(text: string): void {
    input.value = text;
    input.setSelectionRange(text.length, text.length);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: text.at(-1) ?? "" }));
  }

  function press(key: string, keyCode: number): KeyboardEvent {
    const event = new KeyboardEvent("keydown", { key, keyCode, cancelable: true });
    window.dispatchEvent(event);
    return event;
  }

  it("lets Enter through when the query is still below the threshold", () => {
    const cp = activateAfter("Note:");

    const enter = press("Enter", 13);

    expect(errors).toEqual([]);
    expect(enter.defaultPrevented).toBe(false);
    expect(input.value).toBe("Note:");
    cp.close();
  });

  it("lets Tab through when nothing matches", () => {
    const cp = activateAfter("@");
    typeTo("@zz");

    const tab = press("Tab", 9);

    expect(errors).toEqual([]);
    expect(tab.defaultPrevented).toBe(false);
    cp.close();
  });

  it("does not insert a candidate that stopped matching", () => {
    const cp = activateAfter("@");
    typeTo("@ap");
    typeTo("@apz");

    const enter = press("Enter", 13);

    expect(enter.defaultPrevented).toBe(false);
    expect(input.value).toBe("@apz");
    cp.close();
  });

  it("lets every key reach the mode below while nothing is shown", () => {
    const below = new ModeHandle("Below");
    const keys: string[] = [];
    below.addEventListener("keydown", (event) => {
      keys.push(event.sk_keyName ?? "");
    });
    below.enter();
    const cp = activateAfter("10:");
    typeTo("10:3");

    press(":", 186);
    press("Escape", 27);

    expect(keys).toEqual([":", KeyboardUtils.encodeKeystroke("<Esc>")]);
    cp.close();
    below.exit();
  });

  it("keeps keys from the mode below while candidates are shown", () => {
    const below = new ModeHandle("Below");
    const onKeydown = vi.fn();
    below.addEventListener("keydown", onKeydown);
    below.enter();
    const cp = activateAfter("@");
    typeTo("@ap");

    press("p", 80);
    press("Escape", 27);

    expect(onKeydown).not.toHaveBeenCalled();
    expect(cp.element.isConnected).toBe(false);
    expect(getCurrentMode()).toBe(below);
    below.exit();
  });

  it.each([
    ["the query contains whitespace", "10:30 "],
    ["the activator is deleted", "10"],
  ])("ends the prompt once %s", (_reason, text) => {
    const cp = activateAfter("10:");
    typeTo("10:30");
    expect(getCurrentMode()).toBe(cp.mode);

    typeTo(text);

    expect(getCurrentMode()).toBeUndefined();
  });

  it("still takes Enter to insert the selected candidate", () => {
    activateAfter("@");
    typeTo("@ap");

    const enter = press("Enter", 13);

    expect(enter.defaultPrevented).toBe(true);
    expect(input.value).toBe("@apple");
  });
});
