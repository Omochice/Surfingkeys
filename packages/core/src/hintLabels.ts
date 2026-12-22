import { setSanitizedContent } from "./utils";

/** The label the user types to choose a hint element. */
const hintLabel = new WeakMap<HTMLElement, string>();

/** What choosing a hint element yields. */
// Hint payload store: values are a heterogeneous mix (HTMLElement for regional hints, a label string,
// or a { id, windowId } tab descriptor) consumed polymorphically; `unknown` would cascade narrowing
// across every matched-payload reader.
// eslint-disable-next-line typescript/no-explicit-any
const hintLink = new WeakMap<HTMLElement, any>();

type Hint = HTMLElement;

/** Redraw `hints` for the typed `pressedKeys`, reporting the match or how many remain candidates. */
function refreshHints(
  hints: ArrayLike<Hint> & Iterable<Hint>,
  pressedKeys: string,
): { candidates: number; matched?: unknown } {
  const result: { candidates: number; matched?: unknown } = { candidates: 0 };
  if (pressedKeys.length > 0) {
    for (const hint of hints) {
      const label = hintLabel.get(hint) ?? "";
      if (pressedKeys === label) {
        result.matched = hintLink.get(hint);
        break;
      } else if (label.indexOf(pressedKeys) === 0) {
        hint.style.opacity = "1";
        setSanitizedContent(
          hint,
          `<span style="opacity: 0.2;">${pressedKeys}</span>` + label.slice(pressedKeys.length),
        );
        result.candidates++;
      } else {
        hint.style.opacity = "0";
      }
    }
  } else {
    if (hints.length === 1 && hints[0] != null) {
      result.matched = hintLink.get(hints[0]);
    } else {
      for (const hint of hints) {
        hint.style.opacity = "1";
        setSanitizedContent(hint, hintLabel.get(hint) ?? "");
      }
      result.candidates = hints.length;
    }
  }
  return result;
}

export { hintLabel, hintLink, refreshHints };
