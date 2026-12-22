import { listElements } from "./utils";

function isScrollContainer(el: HTMLElement, direction: "x" | "y"): boolean {
  const { overflowX, overflowY } = getComputedStyle(el);
  return ["auto", "scroll", "hidden"].includes(direction === "y" ? overflowY : overflowX);
}

function hasContainment(style: CSSStyleDeclaration): boolean {
  return (
    style.contain !== "none" ||
    // Comparing with `normal` would report a <body> that never moves, because `scroll-state` adds
    // no containment.
    style.containerType.includes("size") ||
    style.contentVisibility !== "visible"
  );
}

/** Whether the viewport takes over the overflow of <body> instead of leaving it to <body>. */
function viewportTakesBodyOverflow(): boolean {
  const root = getComputedStyle(document.documentElement);
  return (
    root.overflowX === "visible" &&
    root.overflowY === "visible" &&
    !hasContainment(root) &&
    !hasContainment(getComputedStyle(document.body))
  );
}

/** Detect whether `el` can scroll by at least `barSize` pixels along `direction`. */
function hasScroll(el: HTMLElement, direction: "x" | "y", barSize: number): boolean {
  const vertical = direction === "y";
  if ((vertical ? el.scrollTop : el.scrollLeft) >= barSize) {
    return true;
  }
  // Writing an offset and reading it back would miss panes with `scroll-behavior: smooth`, and
  // would merge the probe's scroll event with the one of a scroll that follows.
  const visible = vertical ? el.clientHeight : el.clientWidth;
  const hidden = (vertical ? el.scrollHeight : el.scrollWidth) - visible;
  return (
    Math.min(visible, hidden) >= barSize &&
    isScrollContainer(el, direction) &&
    // Trusting the overflow of <body> alone would report a pane that never moves.
    (el !== document.body || !viewportTakesBodyOverflow())
  );
}

/**
 * Collect the page's scrollable elements, containers before their contents and larger ones first,
 * led by the scrolling element when it overflows the viewport. This is heuristic, not exhaustive:
 * only elements scrollable by ≥16px whose scroll size exceeds 200px qualify, and the result is
 * empty when the document has no `<body>`.
 */
function getScrollableElements(): HTMLElement[] {
  // The document may have no <body> yet (document_start) or at all (XML/SVG documents).
  if (!document.body) {
    return [];
  }
  const nodes = listElements(
    document.body,
    NodeFilter.SHOW_ELEMENT,
    (n): n is HTMLElement =>
      n instanceof HTMLElement &&
      ((hasScroll(n, "y", 16) && n.scrollHeight > 200) ||
        (hasScroll(n, "x", 16) && n.scrollWidth > 200)),
  ).toSorted((a: HTMLElement, b: HTMLElement) => {
    if (b.contains(a)) return 1;
    else if (a.contains(b)) return -1;
    return b.scrollHeight * b.scrollWidth - a.scrollHeight * a.scrollWidth;
  });
  // document.scrollingElement will be null when document.body.tagName === "FRAMESET".
  // It belongs to this content script's own document, so instanceof is realm-safe here.
  const scrollingElement = document.scrollingElement;
  if (
    scrollingElement instanceof HTMLElement &&
    (scrollingElement.scrollHeight > window.innerHeight ||
      scrollingElement.scrollWidth > window.innerWidth)
  ) {
    nodes.unshift(scrollingElement);
  }
  return nodes;
}

export { getScrollableElements, hasScroll };
