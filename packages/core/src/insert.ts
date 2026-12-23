import { Result } from "@praha/byethrow";
import { domApiError } from "@sk/common/result";

import { conf } from "./conf";
import { createEmojiPrompt } from "./emojiPrompt";
import type { EngineEnv } from "./engineEnv";
import KeyboardUtils from "./keyboardUtils";
import { type Keymap, createKeymap } from "./keymap";
import { ModeHandle } from "./mode";
import Trie from "./trie";
import { dispatchInputEvent, getRealEdit, isEditable, isTextInput } from "./utils";

/**
 * Find the offset of the next non-word character from `cur`, scanning forward when `dir` is +1 and
 * backward when it is -1.
 */
export function nextNonWord(str: string, dir: number, cur: number): number {
  const nonWord = /\W/;
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(str);
  cur = cur + dir;
  while (true) {
    if (cur < 0) {
      cur = 0;
      break;
    } else if (cur >= str.length) {
      cur = str.length;
      break;
    } else {
      const char = str[cur];
      if (char == null || (nonWord.test(char) && graphemes.containing(cur)?.index === cur)) {
        break;
      }
      cur = cur + dir;
    }
  }
  return cur;
}

/** Delete the word adjacent to `cur` in direction `dir`, returning the new string and cursor offset. */
export function deleteNextWord(str: string, dir: number, cur: number): [string, number] {
  const pos = nextNonWord(str, dir, cur);
  let s = str;
  if (pos > cur) {
    s = str.slice(0, cur) + str.slice(pos);
  } else if (pos < cur) {
    s = str.slice(0, pos) + str.slice(cur);
  }
  return [s, dir > 0 ? cur : pos];
}

function deleteWordInShadowRoot(root: ShadowRoot, direction: "backward" | "forward"): void {
  const selection = document.getSelection();
  const [selected] = selection?.getComposedRanges({ shadowRoots: [root] }) ?? [];
  if (selection == null || selected == null || !root.contains(selected.startContainer)) {
    return;
  }
  if (selection.direction === "backward") {
    selection.setPosition(selected.startContainer, selected.startOffset);
  } else {
    selection.setPosition(selected.endContainer, selected.endOffset);
  }
  selection.modify("extend", direction, "word");
  const [word] = selection.getComposedRanges({ shadowRoots: [root] });
  if (word == null) {
    return;
  }
  // Selection.deleteFromDocument would leave the word in place, as it ignores shadow roots.
  const range = document.createRange();
  range.setStart(word.startContainer, word.startOffset);
  range.setEnd(word.endContainer, word.endOffset);
  range.deleteContents();
  selection.setPosition(range.startContainer, range.startOffset);
}

function deleteWordInSelection(
  element: HTMLElement | null,
  direction: "backward" | "forward",
): void {
  const root = element?.getRootNode();
  if (root instanceof ShadowRoot) {
    // Selection.focusNode would give a position next to the shadow host and edit the page there.
    deleteWordInShadowRoot(root, direction);
    return;
  }
  const selection = document.getSelection()!;
  selection.setPosition(selection.focusNode, selection.focusOffset);
  selection.modify("extend", direction, "word");
  selection.deleteFromDocument();
}

/**
 * The Insert-mode controller. It wraps a private ModeHandle rather than being one, because its
 * `enter(elm, keepCursor)` would otherwise shadow the handle's `enter(priority, reentrant)`.
 */
type InsertMode = {
  eventListeners: ModeHandle["eventListeners"];
  name: string;
  mappings: Trie;
  keymap: Keymap;
  enter(elm: HTMLElement, keepCursor?: boolean): void;
  exit(): void;
  /** Handle a keydown as if Insert mode had been active when it was pressed. */
  handleKeydown(event: Event): void;
  enableEmojiInsertion(): void;
};

function createInsert(env: EngineEnv): InsertMode {
  const mode = new ModeHandle("Insert");
  const keymap = createKeymap(() => self.mappings);

  function moveCursorEOL(): void {
    const element = getRealEdit();
    if (isTextInput(element)) {
      const r = Result.try({
        try: (): void => {
          element.setSelectionRange(element.value.length, element.value.length);
        },
        catch: (cause) => domApiError("setSelectionRange", cause),
      });
      if (Result.isFailure(r)) {
        const { cause } = r.error;
        // InvalidStateError means setSelectionRange does not apply to this element.
        if (!(cause instanceof DOMException && cause.name === "InvalidStateError")) {
          throw cause;
        }
      }
    } else if (element && isEditable(element) && element.childNodes.length > 0) {
      // childNodes is a NodeList, which has no Array#at, so use NodeList#item.
      const node = element.childNodes.item(element.childNodes.length - 1);
      if (node instanceof Text) {
        document.getSelection()!.setPosition(node, node.data.length);
      } else if (node instanceof Element && node.querySelector(".CodeMirror-line")) {
        setEndOfContenteditable(element);
      } else if (node) {
        document.getSelection()!.setPosition(node, node.childNodes.length);
      }
    }
  }

  // From https://stackoverflow.com/questions/1125292/how-to-move-cursor-to-end-of-contenteditable-entity/69727327#69727327
  function setEndOfContenteditable(contentEditableElement: HTMLElement): void {
    const range = document.createRange();
    range.selectNodeContents(contentEditableElement);
    // false collapses to the end rather than the start
    range.collapse(false);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }

  const mappings = new Trie();
  mappings.add(KeyboardUtils.encodeKeystroke("<Ctrl-e>"), {
    annotation: "Move the cursor to the end of the line",
    group: "insertMode",
    code: moveCursorEOL,
  });
  const keyToBOL = KeyboardUtils.platform === "Windows" ? "<Ctrl-f>" : "<Ctrl-a>";
  mappings.add(KeyboardUtils.encodeKeystroke(keyToBOL), {
    annotation: "Move the cursor to the beginning of the line",
    group: "insertMode",
    code: () => {
      const element = getRealEdit();
      if (isTextInput(element)) {
        if (element.selectionStart == null) {
          return;
        }
        element.setSelectionRange(0, 0);
      } else {
        const selection = document.getSelection()!;
        selection.setPosition(selection.focusNode, 0);
      }
    },
  });
  mappings.add(KeyboardUtils.encodeKeystroke("<Ctrl-u>"), {
    annotation: "Delete all entered characters before the cursor",
    group: "insertMode",
    code: () => {
      const element = getRealEdit();
      if (isTextInput(element)) {
        if (element.selectionStart == null) {
          return;
        }
        element.value = element.value.slice(element.selectionStart);
        element.setSelectionRange(0, 0);
      } else {
        const selection = document.getSelection()!;
        const focus = selection.focusNode;
        if (focus instanceof Text) {
          focus.data = focus.data.slice(selection.focusOffset);
        }
      }
      dispatchInputEvent(element);
    },
  });
  mappings.add(KeyboardUtils.encodeKeystroke("<Alt-b>"), {
    annotation: "Move the cursor Backward 1 word",
    group: "insertMode",
    code: () => {
      const element = getRealEdit();
      if (isTextInput(element)) {
        if (element.selectionStart == null) {
          return;
        }
        const pos = nextNonWord(element.value, -1, element.selectionStart);
        element.setSelectionRange(pos, pos);
      } else {
        document.getSelection()!.modify("move", "backward", "word");
      }
    },
  });
  mappings.add(KeyboardUtils.encodeKeystroke("<Alt-f>"), {
    annotation: "Move the cursor Forward 1 word",
    group: "insertMode",
    code: () => {
      const element = getRealEdit();
      if (isTextInput(element)) {
        if (element.selectionStart == null) {
          return;
        }
        const pos = nextNonWord(element.value, 1, element.selectionStart);
        element.setSelectionRange(pos, pos);
      } else {
        document.getSelection()!.modify("move", "forward", "word");
      }
    },
  });
  mappings.add(KeyboardUtils.encodeKeystroke("<Alt-w>"), {
    annotation: "Delete a word backwards",
    group: "insertMode",
    code: () => {
      const element = getRealEdit();
      if (isTextInput(element)) {
        if (element.selectionStart == null) {
          return;
        }
        const pos = deleteNextWord(element.value, -1, element.selectionStart);
        element.value = pos[0];
        element.setSelectionRange(pos[1], pos[1]);
      } else {
        deleteWordInSelection(element, "backward");
      }
      dispatchInputEvent(element);
    },
  });
  mappings.add(KeyboardUtils.encodeKeystroke("<Alt-d>"), {
    annotation: "Delete a word forwards",
    group: "insertMode",
    code: () => {
      const element = getRealEdit();
      if (isTextInput(element)) {
        if (element.selectionStart == null) {
          return;
        }
        const pos = deleteNextWord(element.value, 1, element.selectionStart);
        element.value = pos[0];
        element.setSelectionRange(pos[1], pos[1]);
      } else {
        deleteWordInSelection(element, "forward");
      }
      dispatchInputEvent(element);
    },
  });
  mappings.add(KeyboardUtils.encodeKeystroke("<Esc>"), {
    annotation: "Exit insert mode",
    group: "insertMode",
    stopPropagation: (key: string) => {
      // return true only if bind key is not an ASCII key
      // so that imap(',,', "<Esc>") won't leave a comma in input
      return key.charCodeAt(0) < 256;
    },
    code: () => {
      getRealEdit()?.blur();
      self.exit();
    },
  });

  const emojiPrompt = createEmojiPrompt(env.getExtensionURL("pages/emoji.json"));

  const enableEmojiInsertion = (): void => {
    mappings.add(":", {
      annotation: "Input emoji",
      group: "insertMode",
      stopPropagation: () => false,
      code: () => {
        setTimeout(() => {
          const elm = getRealEdit();
          if (elm) {
            emojiPrompt.activate(elm, { threshold: conf.startToShowEmoji, insertOffset: -1 });
          }
        }, 100);
      },
    });
  };

  mode.addEventListener("keydown", (event) => {
    if (!isEditable(getRealEdit(event))) {
      self.exit();
      return;
    }
    const eventKey = event instanceof KeyboardEvent && !event.altKey ? event.key : undefined;
    if (eventKey && eventKey.charCodeAt(0) > 127) {
      // IME is opened.
      event.sk_suppressed = true;
      return;
    }
    if (event.sk_keyName?.length) {
      keymap.handleKey(event, (last) => {
        // for insert mode to insert unmapped chars with preceding chars same as some mapkeys
        // such as, to insert `,m` in case of mapkey `,,` defined.
        const prefixWord = last.getPrefixWord();
        if (prefixWord) {
          const editEl = getRealEdit();
          if (isTextInput(editEl) && editEl.selectionStart == null) {
            // Assigning the value would move the caret, which this input does not let us restore.
            document.execCommand("insertText", false, prefixWord);
            return;
          }
          if (isTextInput(editEl) && editEl.selectionStart != null) {
            const str = editEl.value;
            const start = editEl.selectionStart;
            editEl.value = str.slice(0, start) + prefixWord + str.slice(editEl.selectionEnd ?? 0);
            const pos = start + prefixWord.length;
            editEl.setSelectionRange(pos, pos);
          } else {
            const selection = document.getSelection();
            if (!selection) {
              return;
            }
            const range = selection.getRangeAt(0);
            const n = document.createTextNode(prefixWord);
            if (selection.type === "Caret") {
              const focus = selection.focusNode;
              if (focus instanceof Text) {
                const pos = selection.focusOffset;
                focus.data = focus.data.slice(0, pos) + prefixWord + focus.data.slice(pos);
                selection.setPosition(focus, pos + prefixWord.length);
              } else {
                range.insertNode(n);
                selection.setPosition(n, n.length);
              }
            } else {
              range.deleteContents();
              range.insertNode(n);
              selection.setPosition(n, n.length);
            }
          }
          dispatchInputEvent(editEl);
        }
      });
    }
    event.sk_suppressed = true;
  });
  mode.addEventListener("focus", (event) => {
    const realTarget = getRealEdit(event);
    // We get a focus event with target = window when the browser window looses focus.
    // Ignore this event.
    if (event.target !== window && !isEditable(realTarget)) {
      self.exit();
    } else {
      event.sk_suppressed = true;
    }
  });

  let element: HTMLElement | undefined;
  const self: InsertMode = {
    eventListeners: mode.eventListeners,
    name: mode.name,
    mappings,
    keymap,
    enableEmojiInsertion,
    enter(elm: HTMLElement, keepCursor?: boolean): void {
      if (elm === document.body) {
        conf.showModeStatus = false;
      }
      let changed = mode.enter(0, true) === -1;
      if (element !== elm) {
        element = elm;
        changed = true;
      }
      if (changed && !keepCursor && conf.cursorAtEndOfInput && elm.nodeName !== "SELECT") {
        moveCursorEOL();
      }
    },
    exit(): void {
      mode.exit();
    },
    handleKeydown(event: Event): void {
      mode.eventListeners["keydown"]?.(event);
    },
  };

  return self;
}

export default createInsert;
