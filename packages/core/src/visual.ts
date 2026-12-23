import { unwrapOr } from "@sk/common/result";

import { conf, getCaseSensitive } from "./conf";
import type { EngineEnv } from "./engineEnv";
import { dispatchSKEvent } from "./events";
import KeyboardUtils from "./keyboardUtils";
import { createKeymap } from "./keymap";
import { ModeHandle, showModeStatus } from "./mode";
import { isSpecialKeyOf } from "./specialKeys";
import Trie from "./trie";
import type { BoundaryPoint } from "./utils";
import {
  actionWithSelectionPreserved,
  dispatchMouseEvent,
  filterAncestors,
  flashPressedLink,
  getTextNodes,
  getTextRect,
  getVisibleElements,
  locateFocusNode,
  setSanitizedContent,
} from "./utils";
import { getWordUnderCursor } from "./wordUnderCursor";

type ClipboardLike = { write(text: string): void };
type HintsLike = {
  create(
    cssSelector: string | Element[] | RegExp,
    // Mirrors hints.create: the hint target is polymorphic and the callback is typed per callsite.
    // eslint-disable-next-line typescript/no-explicit-any
    onHintKey: ((element: any) => void) | null,
    attrs?: Record<string, unknown>,
  ): Promise<number>;
};

type Match = [Node, number, HTMLElement[]];

type NullableBoundaryPoint = { node: Node | null; offset: number };

type VisualMode = {
  eventListeners: ModeHandle["eventListeners"];
  name: string;
  mappings: Trie;
  readonly statusLine: string | undefined;
  enter(): void;
  exit(): void;
  onEnter?(): void;
  onExit?(): void;
  hideCursor(): void;
  showCursor(): void;
  getCursorPixelPos(): DOMRect;
  visualClear(): void;
  emptySelection(): void;
  restore(): void;
  toggle(ex?: string): void;
  star(): void;
  next(backward?: boolean): void;
  feedkeys(keys: string): void;
  visualUpdate(query: string): void;
  visualEnter(query: string): void;
  findSentenceOf(query: string): string;
  style(element: string, style: string): void;
};

/**
 * The find query is deliberately treated as a regular expression, so it is not escaped upfront;
 * only a pattern that fails to compile is searched as a literal.
 */
function buildFindRegExp(query: string): RegExp {
  const flags = getCaseSensitive(query) ? "" : "i";
  try {
    return new RegExp(query, flags);
  } catch {
    return new RegExp(query.replaceAll(/[|\\{}()[\]^$+*?.]/g, String.raw`\$&`), flags);
  }
}

function createVisual(clipboard: ClipboardLike, hints: HintsLike, env: EngineEnv): VisualMode {
  const { notify, getBrowserName } = env;
  const mode = new ModeHandle("Visual");
  const mappings = new Trie();
  const keymap = createKeymap(() => mappings, { enableRepeats: true });

  mode.addEventListener("keydown", (event) => {
    const keyName = event.sk_keyName ?? "";
    if (seekDirection) {
      let shouldExit = false;
      event.sk_stopPropagation = true;
      event.sk_suppressed = true;

      const keyCode = event.keyCode;
      if (typeof keyCode === "number" && KeyboardUtils.isWordChar({ keyCode })) {
        visualSeek(seekDirection, keyName);
        lastF = [seekDirection, keyName];
        shouldExit = true;
      } else if (isSpecialKeyOf("<Esc>", keyName)) {
        shouldExit = true;
      }

      if (shouldExit) {
        mode.statusLine = mode.name + " - " + status[state];
        showModeStatus();
        seekDirection = 0;
      }
    } else if (yankPending && keyName.length) {
      event.sk_stopPropagation = true;
      event.sk_suppressed = true;
      if (!isSpecialKeyOf("<Esc>", keyName)) {
        yankUnit(keyName);
      }
      onStateChange();
    } else if (keyName.length) {
      keymap.handleKey(event);
      if (event.sk_stopPropagation) {
        event.sk_suppressed = true;
      } else if (isSpecialKeyOf("<Esc>", keyName)) {
        if (state > 1) {
          self.hideCursor();
          selection.collapse(selection.anchorNode, selection.anchorOffset);
          self.showCursor();
        } else {
          self.visualClear();
          self.exit();
        }
        state = state > 1 ? 1 : 0;
        onStateChange();
        event.sk_stopPropagation = true;
        event.sk_suppressed = true;
      }
    }
  });
  mode.addEventListener("scroll", () => {
    matches.forEach((m) => {
      const r = unwrapOr<DOMRectList | DOMRect[]>(getTextRect({ node: m[0], offset: m[1] }), [])[0];
      if (r == null) {
        return;
      }
      m[2].forEach((mi) => {
        mi.style.left = document.scrollingElement!.scrollLeft + r.left + "px";
        mi.style.top = document.scrollingElement!.scrollTop + r.top + "px";
      });
    });
  });

  mode.addEventListener("click", () => {
    switch (selection.type) {
      case "None": {
        self.hideCursor();
        state = 0;
        break;
      }
      case "Caret": {
        if (state) {
          self.hideCursor();
          if (state === 0) {
            state = 1;
          }
          self.showCursor();
        }
        break;
      }
      case "Range": {
        if (state) {
          self.hideCursor();
          state = 2;
          self.showCursor();
        }
        break;
      }
    }
    onStateChange();
  });

  mode.addEventListener("resize", () => {
    if (conf.lastQuery) {
      self.visualUpdate(conf.lastQuery);
    }
    const cur = matches[currentOccurrence];
    if (cur) {
      select(cur);
    }
  });
  let selectionMark: HTMLElement[] | null = null;
  const clearSelectionMark = () => {
    if (selectionMark) {
      selectionMark.forEach((m) => {
        m.remove();
      });
    }
  };
  mode.addEventListener("selectionchange", () => {
    clearSelectionMark();
    selectionMark = createSelectionMark(
      { node: selection.anchorNode, offset: selection.anchorOffset },
      { node: selection.focusNode, offset: selection.focusOffset },
    );
  });

  mappings.add("l", {
    annotation: "forward character",
    group: "visualMode",
    code: () => modifySelection("forward", "character"),
  });
  mappings.add("h", {
    annotation: "backward character",
    group: "visualMode",
    code: () => modifySelection("backward", "character"),
  });
  mappings.add("j", {
    annotation: "forward line",
    group: "visualMode",
    code: () => modifySelection("forward", "line"),
  });
  mappings.add("k", {
    annotation: "backward line",
    group: "visualMode",
    code: () => modifySelection("backward", "line"),
  });
  mappings.add("w", {
    annotation: "forward word",
    group: "visualMode",
    code: () => modifySelection("forward", "word"),
  });
  mappings.add("e", {
    annotation: "forward word",
    group: "visualMode",
    code: () => modifySelection("forward", "word"),
  });
  mappings.add("b", {
    annotation: "backward word",
    group: "visualMode",
    code: () => modifySelection("backward", "word"),
  });
  mappings.add(")", {
    annotation: "forward sentence",
    group: "visualMode",
    code: () => modifySelection("forward", "sentence"),
  });
  mappings.add("(", {
    annotation: "backward sentence",
    group: "visualMode",
    code: () => modifySelection("backward", "sentence"),
  });
  mappings.add("}", {
    annotation: "forward paragraphboundary",
    group: "visualMode",
    code: () => modifySelection("forward", "paragraphboundary"),
  });
  mappings.add("{", {
    annotation: "backward paragraphboundary",
    group: "visualMode",
    code: () => modifySelection("backward", "paragraphboundary"),
  });
  mappings.add("0", {
    annotation: "backward lineboundary",
    group: "visualMode",
    code: () => modifySelection("backward", "lineboundary"),
  });
  mappings.add("$", {
    annotation: "forward lineboundary",
    group: "visualMode",
    code: () => modifySelection("forward", "lineboundary"),
  });
  mappings.add("G", {
    annotation: "forward documentboundary",
    group: "visualMode",
    code: () => {
      document.scrollingElement!.scrollTop = document.scrollingElement!.scrollHeight;
      if (getBrowserName() !== "Firefox") {
        modifySelection("forward", "documentboundary");
      } else {
        self.hideCursor();
        selection.setPosition(document.body.lastChild, 0);
        self.showCursor();
      }
      if (matches.length) {
        currentOccurrence = matches.length - 1;
        dispatchSKEvent("front", [
          "showStatus",
          [undefined, undefined, currentOccurrence + 1 + " / " + matches.length],
        ]);
      }
    },
  });
  mappings.add("gg", {
    annotation: "backward documentboundary",
    group: "visualMode",
    code: () => {
      // there may be some fixed-position div for navbar on top on some pages.
      // so scrollIntoView can not send us top, as it's already in view.
      // explicitly set scrollTop 0 here.
      document.scrollingElement!.scrollTop = 0;
      currentOccurrence = 0;
      if (matches.length) {
        dispatchSKEvent("front", [
          "showStatus",
          [undefined, undefined, currentOccurrence + 1 + " / " + matches.length],
        ]);
      }

      if (getBrowserName() !== "Firefox") {
        modifySelection("backward", "documentboundary");
      } else {
        self.hideCursor();
        selection.setPosition(document.body.firstChild, 0);
        self.showCursor();
      }
    },
  });

  mappings.add("o", {
    annotation: "Go to Other end of highlighted text",
    group: "visualMode",
    code: () => {
      self.hideCursor();
      const pos: [Node | null, number] = [selection.anchorNode, selection.anchorOffset];
      selection.collapse(selection.focusNode, selection.focusOffset);
      selection.extend(pos[0]!, pos[1]);
      self.showCursor();
    },
  });
  const units: Record<string, string> = {
    w: "word",
    l: "lineboundary",
    s: "sentence",
    p: "paragraphboundary",
  };
  function selectUnit(w: string): void {
    if (getBrowserName() !== "Firefox" || (w !== "p" && w !== "s")) {
      const unit = units[w];
      // sentence and paragraphboundary not support in firefox
      // document.getSelection().modify("move", "backward", "paragraphboundary")
      // gets 0x80004001 (NS_ERROR_NOT_IMPLEMENTED)
      selection.modify("extend", "forward", unit);
    }
  }
  function yankUnit(w: string): void {
    const pos: [Node | null, number] = [selection.focusNode, selection.focusOffset];
    self.hideCursor();
    selectUnit(w);
    clipboard.write(selection.toString());
    selection.collapseToStart();
    selection.setPosition(pos[0], pos[1]);
    self.showCursor();
  }
  function yankSelection(): void {
    const pos: [Node | null, number] = [selection.focusNode, selection.focusOffset];
    clipboard.write(selection.toString());
    if (conf.modeAfterYank === "Caret") {
      selection.setPosition(pos[0], pos[1]);
      self.showCursor();
      state = 1;
      onStateChange();
    } else if (conf.modeAfterYank === "Normal") {
      state = 2;
      self.toggle();
    }
  }
  mappings.add("y", {
    annotation: "Copy selected text, or yank a word(w) or line(l) or sentence(s) or paragraph(p)",
    group: "visualMode",
    stopPropagation: () => state !== 0,
    // Taking the unit as a parameter would make y wait for another key in Range as well.
    code: () => {
      if (state === 2) {
        yankSelection();
      } else if (state === 1) {
        mode.statusLine = mode.name + " - " + status[state] + " - yank";
        showModeStatus();
        yankPending = true;
      }
    },
  });
  mappings.add("*", {
    annotation: "Search word under the cursor",
    group: "visualMode",
    code: () => {
      self.star();
    },
  });
  function clickLink(element: Element, shiftKey: boolean): void {
    flashPressedLink(element, () => {
      dispatchMouseEvent(element, ["click"], { shiftKey });
    });
  }
  mappings.add(KeyboardUtils.encodeKeystroke("<Enter>"), {
    annotation: "Click on node under cursor.",
    group: "visualMode",
    code: () => {
      const parent = selection.focusNode?.parentElement;
      if (parent) {
        clickLink(parent, false);
      }
    },
  });
  mappings.add(KeyboardUtils.encodeKeystroke("<Shift-Enter>"), {
    annotation: "Click on node under cursor.",
    group: "visualMode",
    code: () => {
      const parent = selection.focusNode?.parentElement;
      if (parent) {
        clickLink(parent, true);
      }
    },
  });
  mappings.add("zt", {
    annotation: "make cursor at top of window.",
    group: "visualMode",
    code: () => {
      const offset = cursor.getBoundingClientRect().top;
      self.hideCursor();
      document.scrollingElement!.scrollTop += offset;
      self.showCursor();
    },
  });
  mappings.add("zz", {
    annotation: "make cursor at center of window.",
    group: "visualMode",
    code: () => {
      const offset = cursor.getBoundingClientRect().top - window.innerHeight / 2;
      self.hideCursor();
      document.scrollingElement!.scrollTop += offset;
      self.showCursor();
    },
  });
  mappings.add("zb", {
    annotation: "make cursor at bottom of window.",
    group: "visualMode",
    code: () => {
      const offset = window.innerHeight - cursor.getBoundingClientRect().bottom;
      self.hideCursor();
      document.scrollingElement!.scrollTop -= offset;
      self.showCursor();
    },
  });
  mappings.add("f", {
    annotation: "Forward to next char.",
    group: "visualMode",
    code: () => {
      mode.statusLine = mode.name + " - " + status[state] + " - forward";
      showModeStatus();
      seekDirection = 1;
    },
  });
  mappings.add("F", {
    annotation: "Backward to next char.",
    group: "visualMode",
    code: () => {
      mode.statusLine = mode.name + " - " + status[state] + " - backward";
      showModeStatus();
      seekDirection = -1;
    },
  });
  mappings.add(";", {
    annotation: "Repeat latest f, F",
    group: "visualMode",
    code: () => {
      if (lastF) {
        visualSeek(lastF[0], lastF[1]);
      }
    },
  });
  mappings.add(",", {
    annotation: "Repeat latest f, F in opposite direction",
    group: "visualMode",
    code: () => {
      if (lastF) {
        visualSeek(-lastF[0], lastF[1]);
      }
    },
  });

  mappings.add("p", {
    annotation: "Expand selection to parent element",
    group: "visualMode",
    code: () => {
      let p: Node | null = selection.focusNode;
      while (p && p !== document.body) {
        p = p.parentElement;
        const textNodes = getTextNodes(p!, /./);
        const firstNode = textNodes[0];
        const lastNode = textNodes.at(-1);
        if (firstNode == null || !(lastNode instanceof Text)) {
          continue;
        }
        const range = selection.getRangeAt(0);
        if (
          range.comparePoint(firstNode, 0) === -1 ||
          range.comparePoint(lastNode, lastNode.length) === 1
        ) {
          self.hideCursor();
          state = 2;
          onStateChange();
          selection.setBaseAndExtent(firstNode, 0, lastNode, lastNode.length);
          self.showCursor();
          break;
        }
      }
    },
  });

  mappings.add("V", {
    annotation: "Select a word(w) or line(l) or sentence(s) or paragraph(p)",
    group: "visualMode",
    code: (w: string) => {
      self.hideCursor();
      state = 2;
      onStateChange();
      selectUnit(w);
      self.showCursor();
    },
  });

  const selection = document.getSelection()!;
  let matches: Match[] = [];
  let currentOccurrence = 0;
  let state = 0;
  const status = ["", "Caret", "Range"];
  const markTemplate = document.createElement("div");
  const cursor = document.createElement("div");
  cursor.className = "surfingkeys_cursor";
  cursor.style.zIndex = "2147483299";

  let yankPending = false;
  let seekDirection = 0;
  let lastF: [number, string] | null = null;

  function visualSeek(dir: number, char: string): void {
    self.hideCursor();
    const lastPosBeforeF: [Node | null, number] = [selection.anchorNode, selection.anchorOffset];
    const { focusNode, focusOffset } = selection;
    if (
      selection.focusNode &&
      selection.focusNode.textContent &&
      selection.focusNode.textContent.length &&
      selection.focusNode.textContent[selection.focusOffset] === char &&
      dir === 1
    ) {
      selection.setPosition(selection.focusNode, selection.focusOffset + 1);
    }
    if (findNextTextNodeBy(char, true, dir === -1)) {
      if (state === 1) {
        selection.setPosition(selection.focusNode, selection.focusOffset - 1);
      } else {
        const found: [Node | null, number] = [selection.focusNode, selection.focusOffset - 1];
        selection.collapseToStart();
        selection.setPosition(lastPosBeforeF[0], lastPosBeforeF[1]);
        selection.extend(found[0]!, found[1]);
      }
    } else {
      selection.setPosition(lastPosBeforeF[0], lastPosBeforeF[1]);
      if (focusNode != null) {
        selection.extend(focusNode, focusOffset);
      }
    }
    self.showCursor();
  }

  function getTextNodeByY(y: number): Node | null {
    let node: Node | null = null;
    const treeWalker = getTextNodes(document.body, /./, 0);
    while (treeWalker.nextNode()) {
      const parent = treeWalker.currentNode.parentNode;
      if (!(parent instanceof Element)) {
        continue;
      }
      const bounds = parent.getBoundingClientRect();
      if (bounds.top > window.innerHeight * y) {
        node = treeWalker.currentNode;
        break;
      }
    }
    return node;
  }

  const hideCursor = (): void => {
    if (document.body.contains(cursor)) {
      cursor.remove();
      dispatchSKEvent("front", ["hideBubble"]);
    }
  };

  const showCursor = (): void => {
    if (
      selection.focusNode &&
      ((selection.focusNode instanceof HTMLElement && selection.focusNode.offsetHeight > 0) ||
        (selection.focusNode.parentNode instanceof HTMLElement &&
          selection.focusNode.parentNode.offsetHeight > 0))
    ) {
      const r = locateFocusNode(selection);
      if (r) {
        cursor.style.position = "fixed";
        cursor.style.left = r.left + "px";
        cursor.style.top = r.top + "px";
        cursor.style.height = r.height + "px";
      }

      document.body.appendChild(cursor);
    }
  };
  const getCursorPixelPos = (): DOMRect => {
    return cursor.getBoundingClientRect();
  };

  function select(found: Match): void {
    self.hideCursor();
    if (selection.anchorNode && state === 2) {
      selection.extend(found[0], found[1]);
    } else {
      selection.setPosition(found[0], found[1]);
    }
    self.showCursor();
  }

  function modifySelection(direction: "forward" | "backward", granularity: string): void {
    const alter = state === 2 ? "extend" : "move";
    self.hideCursor();
    const prevPos: [Node | null, number] = [selection.focusNode, selection.focusOffset];
    selection.modify(alter, direction, granularity);

    if (prevPos[0] === selection.focusNode && prevPos[1] === selection.focusOffset) {
      selection.modify(alter, direction, "word");
    }
    self.showCursor();
  }

  const markHolder = document.createElement("div");
  function createMark(className: string, start: BoundaryPoint, end: BoundaryPoint): HTMLElement[] {
    const rects = unwrapOr<DOMRectList | DOMRect[]>(getTextRect(start, end), []);
    if (rects.length > 100) {
      // avoid hangs due to huge amounts of selection
      return [];
    }
    const marks = Array.from(rects)
      .map((r) => {
        if (r.width > 0 && r.height > 0) {
          const mark = markTemplate.cloneNode(false);
          if (mark instanceof HTMLElement) {
            mark.className = className;
            mark.style.position = "absolute";
            mark.style.zIndex = "2147483299";
            mark.style.left = document.scrollingElement!.scrollLeft + r.left + "px";
            mark.style.top = document.scrollingElement!.scrollTop + r.top + "px";
            mark.style.width = r.width + "px";
            mark.style.height = r.height + "px";
            markHolder.appendChild(mark);
            return mark;
          }
        }
        return null;
      })
      .filter((m): m is HTMLElement => m !== null);
    if (marks.length && !document.documentElement.contains(markHolder)) {
      document.documentElement.prepend(markHolder);
    }
    return marks;
  }
  function createSelectionMark(
    start: NullableBoundaryPoint,
    end: NullableBoundaryPoint,
  ): HTMLElement[] {
    const { node: startNode } = start;
    const { node: endNode } = end;
    if (!startNode || !endNode) return [];
    return createMark(
      "surfingkeys_selection_mark",
      { node: startNode, offset: start.offset },
      { node: endNode, offset: end.offset },
    );
  }
  function createMatchMark(start: BoundaryPoint, end: BoundaryPoint): void {
    const marks = createMark("surfingkeys_match_mark", start, end);

    if (marks.length) {
      matches.push([start.node, start.offset, marks]);
    }
  }

  function highlight(pattern: RegExp): void {
    const globalPattern = new RegExp(pattern.source, "g" + pattern.flags);
    getTextNodes(document.body, pattern).forEach((node) => {
      if (!(node instanceof Text)) {
        return;
      }
      const data = node.data;
      let matches;
      while ((matches = globalPattern.exec(data)) !== null) {
        const match = matches[0];
        if (match.length) {
          const pos = globalPattern.lastIndex - match.length;
          createMatchMark({ node, offset: pos }, { node, offset: pos + match.length });
        } else {
          // Leaving lastIndex in place would make exec return this empty match forever.
          globalPattern.lastIndex++;
        }
      }
    });
    if (matches.length) {
      currentOccurrence = 0;
      for (let i = 0; i < matches.length; i++) {
        const m = matches[i];
        const firstElement = m && m[2][0];
        if (!firstElement) {
          continue;
        }
        const bounds = firstElement.getBoundingClientRect();
        if (bounds.top > 0) {
          currentOccurrence = i;
          break;
        }
      }
      dispatchSKEvent("front", [
        "showStatus",
        [undefined, undefined, currentOccurrence + 1 + " / " + matches.length],
      ]);
    }
  }

  const visualClear = (): void => {
    clearSelectionMark();
    self.hideCursor();
    matches = [];
    setSanitizedContent(markHolder, "");
    markHolder.remove();
    dispatchSKEvent("front", ["showStatus", [undefined, undefined, ""]]);
  };

  const emptySelection = (): void => {
    document.getSelection()!.empty();
  };

  mode.onEnter = () => {
    state = 1;
    onStateChange();
  };

  mode.onExit = () => {
    self.visualClear();
  };

  function onStateChange(): void {
    yankPending = false;
    mode.statusLine = mode.name + " - " + (status[state] ?? "");
    showModeStatus();
  }
  function incState(): void {
    state = (state + 1) % 3;
    onStateChange();
  }

  const restore = (): void => {
    if (selection && selection.anchorNode) {
      selection.setPosition(selection.anchorNode, selection.anchorOffset);
      self.showCursor();
      self.enter();
    }
  };
  const toggle = (ex?: string): void => {
    switch (state) {
      case 1: {
        selection.extend(selection.anchorNode!, selection.anchorOffset);
        incState();
        break;
      }
      case 2: {
        self.hideCursor();
        selection.collapse(selection.focusNode, selection.focusOffset);
        self.exit();
        incState();
        break;
      }
      default: {
        hints.create(conf.textAnchorPattern, (element) => {
          setTimeout(() => {
            selection.setPosition(element[0], element[1]);
            self.enter();
            if (ex === "z") {
              if (element[1] === 0) {
                selection.extend(element[0], element[0].textContent.length);
              } else {
                selection.extend(element[0], element[1] + element[2].length);
              }
              incState();
            }
            self.showCursor();
          }, 0);
        });
        break;
      }
    }
  };

  const star = (): void => {
    if (selection.focusNode && selection.focusNode.nodeValue) {
      const query = getWordUnderCursor();
      if (query && query.length && query !== ".") {
        self.hideCursor();
        const pos: [Node | null, number] = [selection.focusNode, selection.focusOffset];
        notify("updateInputHistory", { find: query });
        self.visualClear();
        highlight(buildFindRegExp(query));
        selection.setPosition(pos[0], pos[1]);
        self.showCursor();
      }
    }
  };

  const next = (backward?: boolean): void => {
    if (matches.length) {
      // need enter visual mode again when modeAfterYank is set to Normal / Caret.
      if (state === 0) {
        self.enter();
      }
      currentOccurrence =
        (backward ? matches.length + currentOccurrence - 1 : currentOccurrence + 1) %
        matches.length;
      const next = matches[currentOccurrence];
      if (next) {
        select(next);
      }
      dispatchSKEvent("front", [
        "showStatus",
        [undefined, undefined, currentOccurrence + 1 + " / " + matches.length],
      ]);
    } else if (conf.lastQuery) {
      highlight(buildFindRegExp(conf.lastQuery));
      self.visualEnter(conf.lastQuery);
    }
  };

  const feedkeys = (keys: string): void => {
    setTimeout(() => {
      const evt = new Event("keydown");
      for (const char of keys) {
        evt.sk_keyName = char;
        keymap.handleKey(evt);
      }
    }, 1);
  };

  function findNextTextNodeBy(query: string, caseSensitive: boolean, backwards: boolean): boolean {
    let found = false;
    // window.find sometimes does not move selection forward
    let firstNode: Node | null = null;
    while (window.find(query, caseSensitive, backwards)) {
      if (selection.anchorNode instanceof Text) {
        found = true;
        break;
      } else if (firstNode === null) {
        firstNode = selection.anchorNode;
      } else if (firstNode === selection.anchorNode) {
        break;
      }
    }
    return found;
  }
  const visualUpdate = (query: string): void => {
    self.visualClear();

    selection.setPosition(getTextNodeByY(0), 0);

    let scrollTop = document.scrollingElement!.scrollTop,
      posToStartFind: [Node | null, number] = [selection.anchorNode, selection.anchorOffset];

    const caseSensitive = getCaseSensitive(query);
    if (findNextTextNodeBy(query, caseSensitive, false)) {
      selection.setPosition(posToStartFind[0], posToStartFind[1]);
    } else {
      selection.setPosition(document.body.firstChild, 0);
    }

    if (findNextTextNodeBy(query, caseSensitive, false)) {
      if (document.scrollingElement!.scrollTop !== scrollTop) {
        // set new start position if there is no occurrence in current view.
        scrollTop = document.scrollingElement!.scrollTop;
        posToStartFind = [selection.anchorNode, selection.anchorOffset];
      }
      createMatchMark(
        { node: selection.anchorNode!, offset: selection.anchorOffset },
        { node: selection.focusNode!, offset: selection.focusOffset },
      );

      while (
        document.scrollingElement!.scrollTop === scrollTop &&
        findNextTextNodeBy(query, caseSensitive, false)
      ) {
        createMatchMark(
          { node: selection.anchorNode!, offset: selection.anchorOffset },
          { node: selection.focusNode!, offset: selection.focusOffset },
        );
      }
      document.scrollingElement!.scrollTop = scrollTop;
      selection.setPosition(posToStartFind[0], posToStartFind[1]);
    }
  };

  const visualEnter = (query: string): void => {
    if (query.length === 0 || query === ".") {
      return;
    }
    self.visualClear();
    highlight(buildFindRegExp(query));
    if (matches.length) {
      self.enter();
      const cur = matches[currentOccurrence];
      if (cur) {
        select(cur);
      }
    } else {
      dispatchSKEvent("front", [
        "showStatus",
        [undefined, undefined, `Pattern not found: ${query}`],
        1000,
      ]);
    }
  };

  const findSentenceOf = (query: string): string => {
    // \b would never match after the last character of a query such as "c++".
    const wholeWordRegex = new RegExp(String.raw`(?<!\w)${RegExp.escape(query)}(?!\w)`);
    let elements: Element[] = getVisibleElements((e, v) => {
      if (e instanceof HTMLElement && wholeWordRegex.test(e.innerText)) {
        v.push(e);
      }
    });
    elements = filterAncestors(elements);

    let sentence = "";
    const firstElement = elements[0];
    if (firstElement == null) {
      return sentence;
    }
    actionWithSelectionPreserved((sel) => {
      sel!.setPosition(firstElement, 0);
      if (window.find(query, false, false, true, true)) {
        selectUnit("s");
        sentence = selection.toString();
      }
    });
    return sentence;
  };

  const styleMap: Record<string, string> = {};
  /**
   * Set styles for visual mode.
   *
   * @example
   *   Visual.style("marks", "background-color: #89a1e2;");
   *   Visual.style("cursor", "background-color: #9065b7;");
   *
   * @param {string} element Element in visual mode, which can be `marks` and `cursor`.
   * @param {string} style Css style
   * @name Visual.style
   */
  const style = (element: string, style: string): void => {
    styleMap[element] = style;

    cursor.setAttribute("style", styleMap["cursor"] || "");
    markTemplate.setAttribute("style", styleMap["marks"] || "");
  };

  const self: VisualMode = {
    eventListeners: mode.eventListeners,
    name: mode.name,
    get statusLine() {
      return mode.statusLine;
    },
    mappings,
    enter() {
      mode.enter();
    },
    exit() {
      mode.exit();
    },
    onEnter: mode.onEnter,
    onExit: mode.onExit,
    hideCursor,
    showCursor,
    getCursorPixelPos,
    visualClear,
    emptySelection,
    restore,
    toggle,
    star,
    next,
    feedkeys,
    visualUpdate,
    visualEnter,
    findSentenceOf,
    style,
  };

  return self;
}

export default createVisual;
