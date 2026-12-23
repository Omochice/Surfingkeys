/**
 * `window.frameElement` belongs to the embedding parent document, which is a different realm, so
 * `instanceof HTMLElement` against this realm's constructor would be `false` even for a real
 * same-origin frame. This duck-typed guard probes for the layout-offset properties directly, which
 * is realm-agnostic.
 */
type LayoutOffsetElement = Element & {
  offsetLeft: number;
  offsetTop: number;
  offsetWidth: number;
  offsetHeight: number;
};

function hasLayoutOffsets(el: Element | null): el is LayoutOffsetElement {
  return (
    el !== null &&
    "offsetLeft" in el &&
    "offsetTop" in el &&
    "offsetWidth" in el &&
    "offsetHeight" in el
  );
}

/**
 * Query a single element the page is statically known to contain, throwing when it is missing
 * because that signals a broken template rather than a condition the caller should branch on.
 */
function requireElement<T extends Element = HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (el === null) {
    throw new Error(`required element not found: ${selector}`);
  }
  return el;
}

/** Drop the element's inline `display`, leaving its visibility to the stylesheets. */
function show(el: HTMLElement): void {
  el.style.display = "";
}

/** Hide the element through its inline `display`. */
function hide(el: HTMLElement): void {
  el.style.display = "none";
}

export { hasLayoutOffsets, hide, requireElement, show };
