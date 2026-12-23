import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { conf } from "./conf";
import type { EngineEnv } from "./engineEnv";
import createInsert, { deleteNextWord, nextNonWord } from "./insert";
import KeyboardUtils from "./keyboardUtils";
import { getCurrentMode, initModeHub } from "./mode";

// insert only reaches the seam via getExtensionURL (for the emoji data); the rest are inert stubs.
const makeEnv = (): EngineEnv => ({
  notify: () => {},
  isInUIFrame: () => false,
  reportIssue: () => {},
  tabOpenLink: () => {},
  getExtensionURL: (path: string) => path,
  log: () => {},
  surfingkeys: undefined,
});

afterEach(() => {
  let leftover = getCurrentMode();
  while (leftover != null) {
    leftover.exit();
    leftover = getCurrentMode();
  }
});

describe("nextNonWord", () => {
  it("moves forward to the first non-word character after the cursor", () => {
    expect(nextNonWord("hello world", 1, 0)).toBe(5);
  });

  it("clamps to the string length when moving forward past the last word", () => {
    expect(nextNonWord("hello world", 1, 5)).toBe(11);
    expect(nextNonWord("foo", 1, 0)).toBe(3);
  });

  it("moves backward to the preceding non-word character", () => {
    expect(nextNonWord("hello world", -1, 11)).toBe(5);
  });

  it("clamps to the start when moving backward past the first word", () => {
    expect(nextNonWord("hello world", -1, 5)).toBe(0);
    expect(nextNonWord("foo", -1, 3)).toBe(0);
  });

  it("treats punctuation as a word boundary", () => {
    expect(nextNonWord("a.b", 1, 0)).toBe(1);
    expect(nextNonWord("a.b", 1, 1)).toBe(3);
  });

  it("stays at the boundary for an empty string", () => {
    expect(nextNonWord("", 1, 0)).toBe(0);
    expect(nextNonWord("", -1, 0)).toBe(0);
  });

  it("steps over a surrogate pair as one character", () => {
    expect(nextNonWord("😀 hi", 1, 0)).toBe(2);
    expect(nextNonWord("hi 😀", -1, 5)).toBe(3);
    expect(nextNonWord("a😀b", -1, 4)).toBe(1);
    expect(nextNonWord("😀abc def", 1, 0)).toBe(5);
  });

  it.each([
    { name: "a flag", emoji: "\u{1F1EF}\u{1F1F5}" },
    { name: "a skin tone", emoji: "\u{1F44D}\u{1F3FD}" },
    { name: "a ZWJ family", emoji: "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}" },
  ])("steps over $name as one character", ({ emoji }) => {
    expect(nextNonWord(`${emoji} hi`, 1, 0)).toBe(emoji.length);
    expect(nextNonWord(`hi ${emoji}`, -1, 3 + emoji.length)).toBe(3);
    expect(nextNonWord(`${emoji}${emoji}`, -1, 2 * emoji.length)).toBe(emoji.length);
  });

  it("does not end a word at a decomposed letter", () => {
    expect(nextNonWord("cafe\u0301s x", 1, 0)).toBe(6);
    expect(nextNonWord("x cafe\u0301s", -1, 8)).toBe(1);
  });
});

describe("deleteNextWord", () => {
  it("deletes forward from the cursor to the next word boundary", () => {
    expect(deleteNextWord("hello world", 1, 0)).toEqual([" world", 0]);
    expect(deleteNextWord("foo bar", 1, 0)).toEqual([" bar", 0]);
  });

  it("deletes backward from the cursor to the previous word boundary", () => {
    expect(deleteNextWord("hello world", -1, 11)).toEqual(["hello", 5]);
    expect(deleteNextWord("foo bar", -1, 7)).toEqual(["foo", 3]);
  });

  it("deletes nothing backward from the start of the string", () => {
    expect(deleteNextWord("a", -1, 0)).toEqual(["a", 0]);
  });

  it("deletes a surrogate pair whole", () => {
    expect(deleteNextWord("hi 😀", -1, 5)).toEqual(["hi ", 3]);
    expect(deleteNextWord("😀 hi", 1, 0)).toEqual([" hi", 0]);
  });

  it("deletes a ZWJ family whole", () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    expect(deleteNextWord(`hi ${family}`, -1, 3 + family.length)).toEqual(["hi ", 3]);
    expect(deleteNextWord(`${family} hi`, 1, 0)).toEqual([" hi", 0]);
  });
});

function getCode(
  insert: ReturnType<typeof createInsert>,
  keystroke: string,
): (() => void) | undefined {
  const encoded = KeyboardUtils.encodeKeystroke(keystroke);
  const node = insert.mappings.find(encoded);
  // meta.code is typed as `(...args: string[]) => void` in the trie; use any here
  // to avoid a cast and recover a plain zero-argument callable.
  const code: any = node?.meta?.code;
  return code;
}

function makeInput(value: string, cursorPos: number): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  document.body.appendChild(input);
  input.value = value;
  input.focus();
  input.setSelectionRange(cursorPos, cursorPos);
  return input;
}

function makeTextarea(value: string, cursorPos: number): HTMLTextAreaElement {
  const ta = document.createElement("textarea");
  document.body.appendChild(ta);
  ta.value = value;
  ta.focus();
  ta.setSelectionRange(cursorPos, cursorPos);
  return ta;
}

// The default editableSelector matches `div.CodeMirror-scroll`, so a
// div with that class makes isEditable() true without relying on jsdom's
// (unimplemented) isContentEditable; tabIndex makes it the activeElement so
// getRealEdit() resolves to it; and it has no setSelectionRange, forcing the
// editable branch.
function makeEditableDiv(): HTMLDivElement {
  const div = document.createElement("div");
  div.className = "CodeMirror-scroll";
  div.tabIndex = 0;
  document.body.appendChild(div);
  div.focus();
  return div;
}

describe("createInsert mapping codes", () => {
  let insert: ReturnType<typeof createInsert>;

  beforeEach(() => {
    insert = createInsert(makeEnv());
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  describe("moveCursorEOL (<Ctrl-e>)", () => {
    it("moves the caret to end of an input value", () => {
      const input = makeInput("hello world", 0);
      const code = getCode(insert, "<Ctrl-e>");
      expect(code).toBeDefined();
      code!();
      expect(input.selectionStart).toBe(11);
      expect(input.selectionEnd).toBe(11);
    });

    it("stays at the end when the caret is already at the end", () => {
      const input = makeInput("abc", 3);
      const code = getCode(insert, "<Ctrl-e>");
      code!();
      expect(input.selectionStart).toBe(3);
    });

    it("works for a textarea", () => {
      const ta = makeTextarea("line one\nline two", 0);
      const code = getCode(insert, "<Ctrl-e>");
      code!();
      expect(ta.selectionStart).toBe(17);
    });
  });

  describe("moveCursorBOL (<Ctrl-a>)", () => {
    it("moves the caret to the start of an input value", () => {
      const input = makeInput("hello world", 6);
      const keystroke = KeyboardUtils.platform === "Windows" ? "<Ctrl-f>" : "<Ctrl-a>";
      const code = getCode(insert, keystroke);
      expect(code).toBeDefined();
      code!();
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(0);
    });

    it("stays at the start when the caret is already at the start", () => {
      const keystroke = KeyboardUtils.platform === "Windows" ? "<Ctrl-f>" : "<Ctrl-a>";
      const input = makeInput("abc", 0);
      const code = getCode(insert, keystroke);
      code!();
      expect(input.selectionStart).toBe(0);
    });
  });

  describe("delete-to-beginning (<Ctrl-u>)", () => {
    it("deletes all characters before the cursor", () => {
      const input = makeInput("hello world", 5);
      const code = getCode(insert, "<Ctrl-u>");
      expect(code).toBeDefined();
      code!();
      expect(input.value).toBe(" world");
      expect(input.selectionStart).toBe(0);
    });

    it("leaves value unchanged when cursor is already at position 0", () => {
      const input = makeInput("hello", 0);
      const code = getCode(insert, "<Ctrl-u>");
      code!();
      expect(input.value).toBe("hello");
      expect(input.selectionStart).toBe(0);
    });

    it("clears the entire value when the cursor is at the end", () => {
      const input = makeInput("abc", 3);
      const code = getCode(insert, "<Ctrl-u>");
      code!();
      expect(input.value).toBe("");
    });
  });

  describe("move backward one word (<Alt-b>)", () => {
    it("moves the caret back by one word", () => {
      const input = makeInput("hello world", 11);
      const code = getCode(insert, "<Alt-b>");
      expect(code).toBeDefined();
      code!();
      expect(input.selectionStart).toBe(5);
      expect(input.selectionEnd).toBe(5);
    });

    it("clamps to 0 when already at or near the start", () => {
      const input = makeInput("hello", 3);
      const code = getCode(insert, "<Alt-b>");
      code!();
      expect(input.selectionStart).toBe(0);
    });
  });

  describe("move forward one word (<Alt-f>)", () => {
    it("moves the caret forward by one word", () => {
      const input = makeInput("hello world", 0);
      const code = getCode(insert, "<Alt-f>");
      expect(code).toBeDefined();
      code!();
      expect(input.selectionStart).toBe(5);
      expect(input.selectionEnd).toBe(5);
    });

    it("clamps to string length when past the last word", () => {
      const input = makeInput("foo", 1);
      const code = getCode(insert, "<Alt-f>");
      code!();
      expect(input.selectionStart).toBe(3);
    });
  });

  describe("delete word backwards (<Alt-w>)", () => {
    it("deletes the word before the cursor", () => {
      const input = makeInput("hello world", 11);
      const code = getCode(insert, "<Alt-w>");
      expect(code).toBeDefined();
      code!();
      expect(input.value).toBe("hello");
      expect(input.selectionStart).toBe(5);
    });

    it("removes only up to the word boundary, leaving subsequent text intact", () => {
      const input = makeInput("foo bar", 7);
      const code = getCode(insert, "<Alt-w>");
      code!();
      expect(input.value).toBe("foo");
      expect(input.selectionStart).toBe(3);
    });

    it("deletes nothing when no text precedes the cursor", () => {
      const input = makeInput("foo bar", 0);
      const code = getCode(insert, "<Alt-w>");
      code!();
      expect(input.value).toBe("foo bar");
    });
  });

  describe("delete word forwards (<Alt-d>)", () => {
    it("deletes the word after the cursor", () => {
      const input = makeInput("hello world", 0);
      const code = getCode(insert, "<Alt-d>");
      expect(code).toBeDefined();
      code!();
      expect(input.value).toBe(" world");
      expect(input.selectionStart).toBe(0);
    });

    it("deletes from mid-word to the next boundary", () => {
      const input = makeInput("foo bar", 0);
      const code = getCode(insert, "<Alt-d>");
      code!();
      expect(input.value).toBe(" bar");
      expect(input.selectionStart).toBe(0);
    });
  });

  it.each(["<Ctrl-u>", "<Alt-w>", "<Alt-d>"])("%s reports the edit to the page", (keystroke) => {
    const input = makeInput("foo bar", 4);
    const seen: string[] = [];
    input.addEventListener("input", () => seen.push(input.value));
    getCode(insert, keystroke)!();
    expect(input.value).not.toBe("foo bar");
    expect(seen).toEqual([input.value]);
  });

  describe("on an input that exposes no caret", () => {
    const keyToBOL = KeyboardUtils.platform === "Windows" ? "<Ctrl-f>" : "<Ctrl-a>";

    it.each([keyToBOL, "<Ctrl-u>", "<Alt-b>", "<Alt-f>", "<Alt-w>", "<Alt-d>"])(
      "%s leaves the text alone and does not throw",
      (keystroke) => {
        const input = document.createElement("input");
        input.type = "email";
        input.value = "user@example.com";
        document.body.append(input);
        input.focus();
        const onInput = vi.fn();
        input.addEventListener("input", onInput);
        expect(() => getCode(insert, keystroke)!()).not.toThrow();
        expect(input.value).toBe("user@example.com");
        expect(onInput).not.toHaveBeenCalled();
      },
    );
  });

  describe("exit (<Esc>)", () => {
    it("blurs the active element and exits the mode", () => {
      const input = makeInput("hello", 0);
      const blurSpy = vi.spyOn(input, "blur");
      const exitSpy = vi.spyOn(insert, "exit");
      const code = getCode(insert, "<Esc>");
      expect(code).toBeDefined();
      code!();
      expect(blurSpy).toHaveBeenCalledOnce();
      expect(exitSpy).toHaveBeenCalledOnce();
    });
  });

  describe("stopPropagation on <Esc>", () => {
    it("returns true for ASCII keys (charCode < 256)", () => {
      const encoded = KeyboardUtils.encodeKeystroke("<Esc>");
      const node = insert.mappings.find(encoded);
      const sp: any = node?.meta?.stopPropagation;
      expect(typeof sp).toBe("function");
      expect(sp(",")).toBe(true);
      expect(sp("\x1B")).toBe(true);
    });
  });

  describe("enableEmojiInsertion", () => {
    it("registers a `:` mapping after enableEmojiInsertion() is called", () => {
      expect(insert.mappings.find(":")).toBeUndefined();
      insert.enableEmojiInsertion();
      const node = insert.mappings.find(":");
      expect(node).toBeDefined();
      expect(node?.meta?.annotation).toBe("Input emoji");
    });

    it("the `:` mapping has stopPropagation that always returns false", () => {
      insert.enableEmojiInsertion();
      const node = insert.mappings.find(":");
      const sp: any = node?.meta?.stopPropagation;
      expect(typeof sp).toBe("function");
      expect(sp()).toBe(false);
    });
  });

  describe("initial mappings are registered", () => {
    it("has a mapping for <Ctrl-e>", () => {
      const node = insert.mappings.find(KeyboardUtils.encodeKeystroke("<Ctrl-e>"));
      expect(node?.meta?.annotation).toBe("Move the cursor to the end of the line");
    });

    it("has a mapping for <Ctrl-u>", () => {
      const node = insert.mappings.find(KeyboardUtils.encodeKeystroke("<Ctrl-u>"));
      expect(node?.meta?.annotation).toBe("Delete all entered characters before the cursor");
    });

    it("has a mapping for <Alt-b>", () => {
      const node = insert.mappings.find(KeyboardUtils.encodeKeystroke("<Alt-b>"));
      expect(node?.meta?.annotation).toBe("Move the cursor Backward 1 word");
    });

    it("has a mapping for <Alt-f>", () => {
      const node = insert.mappings.find(KeyboardUtils.encodeKeystroke("<Alt-f>"));
      expect(node?.meta?.annotation).toBe("Move the cursor Forward 1 word");
    });

    it("has a mapping for <Alt-w>", () => {
      const node = insert.mappings.find(KeyboardUtils.encodeKeystroke("<Alt-w>"));
      expect(node?.meta?.annotation).toBe("Delete a word backwards");
    });

    it("has a mapping for <Alt-d>", () => {
      const node = insert.mappings.find(KeyboardUtils.encodeKeystroke("<Alt-d>"));
      expect(node?.meta?.annotation).toBe("Delete a word forwards");
    });

    it("has a mapping for <Esc>", () => {
      const node = insert.mappings.find(KeyboardUtils.encodeKeystroke("<Esc>"));
      expect(node?.meta?.annotation).toBe("Exit insert mode");
    });
  });
});

describe("createInsert mapping codes — contenteditable (no setSelectionRange) branch", () => {
  let insert: ReturnType<typeof createInsert>;

  beforeEach(() => {
    insert = createInsert(makeEnv());
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("moveCursorEOL places the caret at the end of a trailing text node", () => {
    const div = makeEditableDiv();
    const text = document.createTextNode("hello");
    div.appendChild(text);
    getCode(insert, "<Ctrl-e>")!();
    const sel = document.getSelection();
    expect(sel?.focusNode).toBe(text);
    expect(sel?.focusOffset).toBe(5);
  });

  it("moveCursorEOL places the caret after the last child node when it is an element", () => {
    const div = makeEditableDiv();
    const span = document.createElement("span");
    span.append(document.createTextNode("a"), document.createTextNode("b"));
    div.appendChild(span);
    getCode(insert, "<Ctrl-e>")!();
    const sel = document.getSelection();
    expect(sel?.focusNode).toBe(span);
    expect(sel?.focusOffset).toBe(2);
  });

  it("moveCursorEOL collapses the selection to the end for a CodeMirror line child", () => {
    const div = makeEditableDiv();
    // The branch checks `node.querySelector(".CodeMirror-line")` on the last
    // child, so the CodeMirror line must be a descendant of that child, not the
    // child itself.
    const wrapper = document.createElement("div");
    const cmLine = document.createElement("div");
    cmLine.className = "CodeMirror-line";
    cmLine.textContent = "code";
    wrapper.appendChild(cmLine);
    div.appendChild(wrapper);
    getCode(insert, "<Ctrl-e>")!();
    const sel = document.getSelection();
    expect(sel?.isCollapsed).toBe(true);
  });

  it("moveCursorEOL does nothing for an empty editable (no child nodes)", () => {
    makeEditableDiv();
    document.getSelection()?.removeAllRanges();
    getCode(insert, "<Ctrl-e>")!();
    expect(document.getSelection()?.rangeCount).toBe(0);
  });

  it("move-to-BOL sets the caret to offset 0 of the focus node", () => {
    const div = makeEditableDiv();
    const text = document.createTextNode("hello");
    div.appendChild(text);
    document.getSelection()?.setPosition(text, 5);
    const keyToBOL = KeyboardUtils.platform === "Windows" ? "<Ctrl-f>" : "<Ctrl-a>";
    getCode(insert, keyToBOL)!();
    const sel = document.getSelection();
    expect(sel?.focusNode).toBe(text);
    expect(sel?.focusOffset).toBe(0);
  });

  it("delete-to-beginning (<Ctrl-u>) trims the focus text node up to the caret", () => {
    const div = makeEditableDiv();
    const text = document.createTextNode("hello world");
    div.appendChild(text);
    document.getSelection()?.setPosition(text, 6);
    getCode(insert, "<Ctrl-u>")!();
    expect(text.data).toBe("world");
  });

  it("delete-to-beginning (<Ctrl-u>) reports the edit to the page", () => {
    const div = makeEditableDiv();
    const text = document.createTextNode("hello world");
    div.appendChild(text);
    document.getSelection()?.setPosition(text, 6);
    const seen: (string | null)[] = [];
    div.addEventListener("input", () => seen.push(div.textContent));
    getCode(insert, "<Ctrl-u>")!();
    expect(seen).toEqual(["world"]);
  });

  describe("deleting a word", () => {
    // jsdom has no Selection.modify, so the word motion lands on a position chosen by the test.
    function stubWordMotion(node: Text, offset: number): void {
      const selection = document.getSelection()!;
      Object.assign(selection, {
        modify: (alter: string) => {
          if (alter === "extend") {
            selection.extend(node, offset);
          } else {
            selection.setPosition(node, offset);
          }
        },
      });
    }

    function makeParagraphs(): { host: HTMLElement; first: Text; second: Text } {
      const host = makeEditableDiv();
      const [first, second] = ["hello world", "foo bar baz qux quux"].map((content) => {
        const text = document.createTextNode(content);
        const paragraph = document.createElement("p");
        paragraph.append(text);
        host.append(paragraph);
        return text;
      });
      return { host, first: first!, second: second! };
    }

    afterEach(() => {
      Reflect.deleteProperty(document.getSelection()!, "modify");
    });

    it("<Alt-w> removes the text between the caret and the previous word start", () => {
      const { host, first } = makeParagraphs();
      document.getSelection()!.setPosition(first, 11);
      stubWordMotion(first, 6);
      getCode(insert, "<Alt-w>")!();
      expect(host.textContent).toBe("hello foo bar baz qux quux");
    });

    it("<Alt-d> removes the text between the caret and the next word end", () => {
      const { host, second } = makeParagraphs();
      document.getSelection()!.setPosition(second, 0);
      stubWordMotion(second, 3);
      getCode(insert, "<Alt-d>")!();
      expect(host.textContent).toBe("hello world bar baz qux quux");
    });

    it.each(["<Alt-w>", "<Alt-d>"])("%s reports the edit to the page", (keystroke) => {
      const { host, first } = makeParagraphs();
      document.getSelection()!.setPosition(first, 11);
      stubWordMotion(first, 6);
      const seen: (string | null)[] = [];
      host.addEventListener("input", () => seen.push(host.textContent));
      getCode(insert, keystroke)!();
      expect(seen).toEqual(["hello foo bar baz qux quux"]);
    });

    it("<Alt-w> duplicates no text when the motion ends in the previous paragraph", () => {
      const { host, first, second } = makeParagraphs();
      document.getSelection()!.setPosition(second, 0);
      stubWordMotion(first, 11);
      getCode(insert, "<Alt-w>")!();
      expect(host.textContent).toBe("hello worldfoo bar baz qux quux");
    });

    it("<Alt-d> duplicates no text when the motion ends in the next paragraph", () => {
      const { host, first, second } = makeParagraphs();
      document.getSelection()!.setPosition(first, 11);
      stubWordMotion(second, 0);
      getCode(insert, "<Alt-d>")!();
      expect(host.textContent).toBe("hello worldfoo bar baz qux quux");
    });

    it("measures the word from the focus of a selected range", () => {
      const { host, first } = makeParagraphs();
      document.getSelection()!.setBaseAndExtent(first, 0, first, 11);
      stubWordMotion(first, 6);
      getCode(insert, "<Alt-w>")!();
      expect(host.textContent).toBe("hello foo bar baz qux quux");
    });

    describe("in a shadow root", () => {
      afterEach(() => {
        vi.restoreAllMocks();
      });

      function makeShadowEditor(): { page: Text; editor: HTMLElement; text: Text } {
        const page = document.createTextNode("page words");
        const host = document.createElement("div");
        document.body.append(page, host);
        const editor = makeEditableDiv();
        const text = document.createTextNode("foo bar baz");
        editor.append(text);
        host.attachShadow({ mode: "open" }).append(editor);
        editor.focus();
        return { page, editor, text };
      }

      // jsdom selects nothing in a shadow root, and Chromium reports the focus of such a selection
      // as a position next to the host and deletes nothing from the document.
      function stubSelection(node: Node, anchorOffset: number, focusOffset: number) {
        let anchor = { node, offset: anchorOffset };
        let focus = { node, offset: focusOffset };
        const isBackward = (): boolean => focus.offset < anchor.offset;
        const selection = {
          focusNode: document.body,
          focusOffset: 1,
          get direction() {
            return isBackward() ? "backward" : "forward";
          },
          setPosition(node: Node, offset: number) {
            anchor = focus = { node, offset };
          },
          modify(_alter: string, direction: string) {
            focus = { node: focus.node, offset: direction === "backward" ? 4 : 7 };
          },
          getComposedRanges() {
            const [start, end] = isBackward() ? [focus, anchor] : [anchor, focus];
            return [
              {
                startContainer: start.node,
                startOffset: start.offset,
                endContainer: end.node,
                endOffset: end.offset,
              },
            ];
          },
          deleteFromDocument() {},
        };
        vi.spyOn(document, "getSelection").mockReturnValue(selection as unknown as Selection);
        return { getFocus: () => focus };
      }

      it.each([
        { keystroke: "<Alt-w>", anchor: 7, focus: 7 },
        { keystroke: "<Alt-w>", anchor: 0, focus: 7 },
        { keystroke: "<Alt-d>", anchor: 4, focus: 4 },
        { keystroke: "<Alt-d>", anchor: 11, focus: 4 },
      ])(
        "$keystroke edits only the editor for a selection from $anchor to $focus",
        ({ keystroke, anchor, focus }) => {
          const { page, editor, text } = makeShadowEditor();
          const { getFocus } = stubSelection(text, anchor, focus);
          const seen: (string | null)[] = [];
          editor.addEventListener("input", () => seen.push(editor.textContent));
          getCode(insert, keystroke)!();
          expect(page.data).toBe("page words");
          expect(seen).toEqual(["foo  baz"]);
          expect(getFocus()).toEqual({ node: text, offset: 4 });
        },
      );

      it("deletes nothing when the selection is outside the editor", () => {
        const { page, editor } = makeShadowEditor();
        stubSelection(page, 10, 10);
        getCode(insert, "<Alt-w>")!();
        expect(page.data).toBe("page words");
        expect(editor.textContent).toBe("foo bar baz");
      });
    });
  });
});

describe("createInsert moveCursorEOL — setSelectionRange failure handling", () => {
  let insert: ReturnType<typeof createInsert>;

  beforeEach(() => {
    insert = createInsert(makeEnv());
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("swallows an InvalidStateError thrown by setSelectionRange", () => {
    const input = makeInput("abc", 0);
    input.setSelectionRange = () => {
      throw new DOMException("not applicable", "InvalidStateError");
    };
    expect(() => getCode(insert, "<Ctrl-e>")!()).not.toThrow();
    expect(input.value).toBe("abc");
  });

  it("rethrows any non-InvalidStateError from setSelectionRange", () => {
    const input = makeInput("abc", 0);
    const boom = new DOMException("nope", "IndexSizeError");
    input.setSelectionRange = () => {
      throw boom;
    };
    expect(() => getCode(insert, "<Ctrl-e>")!()).toThrow(boom);
  });
});

function getKeydownHandler(insert: ReturnType<typeof createInsert>): (event: any) => void {
  return (insert as any).eventListeners["keydown"];
}

function getFocusHandler(insert: ReturnType<typeof createInsert>): (event: any) => void {
  return (insert as any).eventListeners["focus"];
}

describe("createInsert keydown event listener", () => {
  let insert: ReturnType<typeof createInsert>;

  beforeEach(() => {
    insert = createInsert(makeEnv());
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("sets sk_suppressed when the key has charCode > 127 (IME open)", () => {
    const input = makeInput("hello", 0);
    const handler = getKeydownHandler(insert);
    const event: any = { key: "あ", target: input, sk_keyName: "" };
    handler(event);
    expect(event.sk_suppressed).toBe(true);
  });

  it("runs a mapping whose Option key macOS reports as a symbol", () => {
    const input = makeInput("foo bar", 7);
    input.addEventListener("keydown", (event) => {
      event.sk_keyName = KeyboardUtils.getKeyChar(event);
      getKeydownHandler(insert)(event);
    });
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "∫", code: "KeyB", keyCode: 66, altKey: true }),
    );
    expect(input.selectionStart).toBe(3);
  });

  it("exits insert mode when the focused element is not editable", () => {
    const div = document.createElement("div");
    document.body.appendChild(div);
    div.focus();
    const exitSpy = vi.spyOn(insert, "exit");
    const handler = getKeydownHandler(insert);
    const event: any = { key: "a", target: div, sk_keyName: "a" };
    handler(event);
    expect(exitSpy).toHaveBeenCalledOnce();
  });

  it.each(["j", "о"])("leaves %s to the next mode when the page has taken focus away", (key) => {
    const exitSpy = vi.spyOn(insert, "exit");
    const event = new KeyboardEvent("keydown", { key });
    document.body.addEventListener("keydown", getKeydownHandler(insert), { once: true });
    document.body.dispatchEvent(event);
    expect(exitSpy).toHaveBeenCalledOnce();
    expect(event.sk_suppressed).toBeFalsy();
  });

  it("sets sk_suppressed=true at end of handler for a mapped editable key", () => {
    const input = makeInput("hello", 0);
    const handler = getKeydownHandler(insert);
    const event: any = {
      key: "a",
      target: input,
      sk_keyName: KeyboardUtils.encodeKeystroke("<Ctrl-e>"),
      isTrusted: false,
    };
    handler(event);
    expect(event.sk_suppressed).toBe(true);
  });

  describe("typing the swallowed prefix of an abandoned sequence", () => {
    function abandonSequence(target: HTMLElement): void {
      insert.mappings.add(",,", { code: () => {} });
      for (const sk_keyName of [",", "m"]) {
        getKeydownHandler(insert)({ target, sk_keyName, isTrusted: false });
      }
    }

    it("reports the edit of an input to the page", () => {
      const input = makeInput("foo", 3);
      const seen: string[] = [];
      input.addEventListener("input", () => seen.push(input.value));
      abandonSequence(input);
      expect(seen).toEqual(["foo,"]);
    });

    it("reports the edit of a contenteditable to the page", () => {
      const div = makeEditableDiv();
      const text = document.createTextNode("foo");
      div.append(text);
      document.getSelection()!.setPosition(text, 3);
      const seen: (string | null)[] = [];
      div.addEventListener("input", () => seen.push(div.textContent));
      abandonSequence(div);
      expect(seen).toEqual(["foo,"]);
    });

    describe("into an input that exposes no caret", () => {
      afterEach(() => {
        Reflect.deleteProperty(document, "execCommand");
      });

      it("inserts it through the browser and leaves the page alone", () => {
        const paragraph = document.createElement("p");
        paragraph.textContent = "page";
        const input = document.createElement("input");
        input.type = "email";
        document.body.append(paragraph, input);
        input.focus();
        document.getSelection()!.setPosition(paragraph.firstChild, 4);
        // jsdom has no execCommand.
        const execCommand = vi.fn((_command: string, _showUI: boolean, text: string) => {
          input.value += text;
          return input.dispatchEvent(new InputEvent("input", { bubbles: true }));
        });
        Object.assign(document, { execCommand });
        const seen: string[] = [];
        input.addEventListener("input", () => seen.push(input.value));
        abandonSequence(input);
        expect(execCommand.mock.calls).toEqual([["insertText", false, ","]]);
        expect(seen).toEqual([","]);
        expect(document.body.textContent).toBe("page");
      });
    });

    function select(target: HTMLElement, start: number, end: number): void {
      if (target instanceof HTMLInputElement) {
        target.setSelectionRange(start, end);
      } else {
        const text = target.firstChild!;
        document.getSelection()!.setBaseAndExtent(text, start, text, end);
      }
    }

    function splitAtCaret(target: HTMLElement): [string, string] {
      if (target instanceof HTMLInputElement) {
        expect(target.selectionEnd).toBe(target.selectionStart);
        const caret = target.selectionStart!;
        return [target.value.slice(0, caret), target.value.slice(caret)];
      }
      const selection = document.getSelection()!;
      expect(selection.isCollapsed).toBe(true);
      const before = document.createRange();
      before.selectNodeContents(target);
      before.setEnd(selection.focusNode!, selection.focusOffset);
      const caret = before.toString().length;
      return [target.textContent.slice(0, caret), target.textContent.slice(caret)];
    }

    function cancelledKeys(target: HTMLElement, keys: string): boolean[] {
      initModeHub(makeEnv());
      insert.enter(target, true);
      return Array.from(keys, (key) => {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      });
    }

    describe.each([
      ["an input", (text: string) => makeInput(text, 0)],
      [
        "a contenteditable",
        (text: string) => {
          const div = makeEditableDiv();
          div.textContent = text;
          return div;
        },
      ],
    ])("in %s", (_, make) => {
      it.each([
        ["at the caret", "ab", 1, 1, ["a,", "b"]],
        ["over the selected text", "abcd", 1, 3, ["a,", "d"]],
      ])("puts the prefix %s and lets the browser type the last key", (...args) => {
        const [, text, start, end, expected] = args;
        const target = make(text);
        insert.mappings.add(",,", { code: () => {} });
        select(target, start, end);

        expect(cancelledKeys(target, ",m")).toEqual([true, false]);

        expect(splitAtCaret(target)).toEqual(expected);
      });

      it("leaves the text alone when the sequence is completed", () => {
        const target = make("ab");
        const code = vi.fn();
        insert.mappings.add(",,", { code });
        select(target, 1, 1);

        expect(cancelledKeys(target, ",,")).toEqual([true, true]);

        expect(code).toHaveBeenCalledOnce();
        expect(splitAtCaret(target)).toEqual(["a", "b"]);
      });
    });
  });

  it("does not set sk_suppressed from IME branch when key is ASCII", () => {
    const input = makeInput("hello", 0);
    const handler = getKeydownHandler(insert);
    const event: any = { key: "a", target: input, sk_keyName: "" };
    handler(event);
    expect(event.sk_suppressed).toBe(true);
  });
});

describe("createInsert focus event listener", () => {
  let insert: ReturnType<typeof createInsert>;

  beforeEach(() => {
    insert = createInsert(makeEnv());
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("exits insert mode when a non-editable element receives focus", () => {
    const div = document.createElement("div");
    document.body.appendChild(div);
    const exitSpy = vi.spyOn(insert, "exit");
    const handler = getFocusHandler(insert);
    const event: any = { target: div };
    handler(event);
    expect(exitSpy).toHaveBeenCalledOnce();
  });

  it("sets sk_suppressed when an editable element receives focus", () => {
    const input = makeInput("hello", 0);
    const handler = getFocusHandler(insert);
    const event: any = { target: input };
    handler(event);
    expect(event.sk_suppressed).toBe(true);
  });

  it("sets sk_suppressed when target is window (window-lost-focus event)", () => {
    const handler = getFocusHandler(insert);
    const event: any = { target: window };
    handler(event);
    expect(event.sk_suppressed).toBe(true);
  });
});

describe("createInsert enter override", () => {
  let insert: ReturnType<typeof createInsert>;

  afterEach(() => {
    document.body.innerHTML = "";
    conf.showModeStatus = false;
    conf.cursorAtEndOfInput = true;
  });

  beforeEach(() => {
    insert = createInsert(makeEnv());
  });

  it("sets showModeStatus=false when the element is document.body", () => {
    conf.showModeStatus = true;
    insert.enter(document.body);
    expect(conf.showModeStatus).toBe(false);
  });

  it("moves the cursor to end of input when entering a new element with cursorAtEndOfInput", () => {
    conf.cursorAtEndOfInput = true;
    const input = makeInput("hello world", 0);
    insert.enter(input);
    expect(input.selectionStart).toBe(11);
  });

  it("does not move cursor when keepCursor is true", () => {
    conf.cursorAtEndOfInput = true;
    const input = makeInput("hello world", 0);
    insert.enter(input, true);
    expect(input.selectionStart).toBe(0);
  });

  it("does not move cursor when cursorAtEndOfInput is false", () => {
    conf.cursorAtEndOfInput = false;
    const input = makeInput("hello world", 0);
    insert.enter(input);
    expect(input.selectionStart).toBe(0);
  });

  it("does not move cursor when the element is a SELECT element", () => {
    conf.cursorAtEndOfInput = true;
    const sel = document.createElement("select");
    document.body.appendChild(sel);
    sel.focus();
    const setSelectionRange = vi.fn();
    (sel as unknown as { setSelectionRange: () => void }).setSelectionRange = setSelectionRange;

    insert.enter(sel);

    expect(setSelectionRange).not.toHaveBeenCalled();
  });

  it("entering the same element twice does not move cursor on the second call (not changed)", () => {
    conf.cursorAtEndOfInput = true;
    const input = makeInput("hello world", 0);
    insert.enter(input);
    input.setSelectionRange(3, 3);
    insert.enter(input);
    expect(input.selectionStart).toBe(3);
  });
});

describe("nextNonWord — boundary conditions", () => {
  it("stops immediately when the first scanned character is non-word (char is undefined via out-of-bounds)", () => {
    expect(nextNonWord("ab", 1, 1)).toBe(2);
  });

  it("moves backward and stops at the first non-word character encountered", () => {
    expect(nextNonWord("a.b", -1, 2)).toBe(1);
  });
});

describe("deleteNextWord — non-word character at the cursor", () => {
  it("deletes it forward", () => {
    expect(deleteNextWord(".", 1, 0)).toEqual(["", 0]);
  });

  it("keeps it backward at the start of the string", () => {
    expect(deleteNextWord(".", -1, 0)).toEqual([".", 0]);
  });
});
