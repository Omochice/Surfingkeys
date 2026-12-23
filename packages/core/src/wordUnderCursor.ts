import { unwrapOr } from "@sk/common/result";

import { getTextRect } from "./utils";

/** The start and length of the word nearest to `offset`, or of the whole text when it holds no word. */
function getNearestWord(text: string, offset: number): [number, number] {
  let ret: [number, number] = [0, text.length];
  const nonWord = /\W/;
  if (offset < 0) {
    offset = 0;
  } else if (offset >= text.length) {
    offset = text.length - 1;
  }
  const at = (idx: number): string => text[idx] ?? "";
  let found = true;
  if (nonWord.test(at(offset))) {
    let delta = 0;
    found = false;
    while (!found && (offset > delta || offset + delta < text.length)) {
      delta++;
      found =
        (offset - delta >= 0 && !nonWord.test(at(offset - delta))) ||
        (offset + delta < text.length && !nonWord.test(at(offset + delta)));
    }
    offset =
      offset - delta >= 0 && !nonWord.test(at(offset - delta)) ? offset - delta : offset + delta;
  }
  if (found) {
    let start = offset,
      end = offset;
    while (start >= 0 && !nonWord.test(at(start))) {
      start--;
    }
    while (end < text.length && !nonWord.test(at(end))) {
      end++;
    }
    ret = [start + 1, end - start - 1];
  }
  return ret;
}

let clickPos: [number, number] | null = null;
document.addEventListener("mousedown", (event) => {
  clickPos = [event.clientX, event.clientY];
});

/** The word at the selection focus; with `mouseCursor`, only if the last mouse press hit it. */
function getWordUnderCursor(mouseCursor?: boolean): string | null {
  const selection = document.getSelection()!;
  if (selection.focusNode && selection.focusNode.textContent) {
    const range = getNearestWord(selection.focusNode.textContent, selection.focusOffset);
    const selRect = unwrapOr<DOMRectList | DOMRect[]>(
      getTextRect(
        { node: selection.focusNode, offset: range[0] },
        { node: selection.focusNode, offset: range[0] + range[1] },
      ),
      [],
    )[0];
    const word = selection.focusNode.textContent.slice(range[0], range[0] + range[1]);
    if (
      selRect &&
      word &&
      (!mouseCursor ||
        (clickPos && rectContains(selRect, { x: clickPos[0], y: clickPos[1] }, { x: 0, y: 0 })))
    ) {
      return word.trim();
    }
  }
  return null;
}

function rectContains(
  rect: DOMRect,
  point: { x: number; y: number },
  tolerance: { x: number; y: number },
): boolean {
  return (
    point.y > rect.top - tolerance.y &&
    point.y < rect.bottom + tolerance.y &&
    point.x > rect.left - tolerance.x &&
    point.x < rect.right + tolerance.x
  );
}

export { getNearestWord, getWordUnderCursor };
