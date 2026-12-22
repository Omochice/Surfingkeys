import { conf } from "./conf";
import { dispatchSKEvent } from "./events";
import KeyboardUtils from "./keyboardUtils";
import { createKeymap } from "./keymap";
import { ModeHandle, getCurrentMode, showModeStatus, suppressKeyUp } from "./mode";
import { isSpecialKeyOf } from "./specialKeys";
import Trie from "./trie";
import {
  createElementWithContent,
  dispatchMouseEvent,
  filterInvisibleElements,
  filterOverlapElements,
  flashPressedLink,
  getAnnotations,
  getClickableElements,
  getColor,
  getCssSelectorsOfEditable,
  getRealRect,
  getTextNodePos,
  getVisibleElements,
  hintLabel,
  hintLink,
  htmlEncode,
  initSKFunctionListener,
  isEditable,
  isElementClickable,
  isElementDrawn,
  listElements,
  refreshHints,
  setSanitizedContent,
} from "./utils";

// Kept off the element so the hint node need not carry these as expandos.
const skColorIndices = new WeakMap<Element, number>();
const zIndices = new WeakMap<HTMLElement, string>();

type InsertLike = { enter(elm: HTMLElement, keepCursor?: boolean): void; exit(): void };
type NormalLike = {
  isScrollKeyInHints(key: string): boolean;
  passFocus(b: boolean): void;
  appendKeysForRepeat(mode: string, keys: string): void;
  disable(onElement?: boolean): void;
};
type ClipboardLike = { write(text: string): void };

type ScrollHooks = { onScrollStarted(): void; onScrollDone(): void };

// Scroll notifications go only to the top-of-stack mode. Keying the hooks by the private ModeHandle
// (the object actually pushed onto the mode stack) lets the probe resolve them through
// getCurrentMode() without the hints / regional-hints controllers exposing the hooks publicly.
const scrollHooks = new WeakMap<ModeHandle, ScrollHooks>();

type Behaviours = {
  mouseEvents: string[];
  multipleHits?: boolean;
  tabbed?: boolean;
  active?: boolean;
  regionalHints?: boolean;
  statusLine?: string;
  [key: string]: unknown;
};

type RegionalHintsMode = { attach(elm: HTMLElement): void };

/**
 * The hints controller wraps a private {@link ModeHandle} rather than being one: it does its own
 * prefix matching in its keydown listener and never assigns `mappings`.
 */
type HintsMode = {
  setNumeric(): void;
  setCharacters(chars: string): void;
  getCharacters(): string;
  // Hint target is polymorphic (a DOM element or a text-anchor tuple); callers register callbacks
  // typed for their own specific target shape, which an `unknown`/union parameter would reject.
  // eslint-disable-next-line typescript/no-explicit-any
  dispatchMouseClick(element: any): void;
  click(links: string | Element[], force?: boolean): void;
  previousPage(): boolean;
  nextPage(): boolean;
  genLabels(total: number): string[];
  coordinate(): { top: number; left: number };
  createInputLayer(): void;
  getSelector(): string | Element[] | RegExp;
  create(
    cssSelector: string | Element[] | RegExp,
    // Callers pass callbacks typed for their specific hint target (HTMLElement, anchor tuple, ...);
    // a union/unknown parameter would make those per-callsite-typed callbacks unassignable.
    // eslint-disable-next-line typescript/no-explicit-any
    onHintKey: ((element: any) => void) | null,
    attrs?: Record<string, unknown>,
  ): Promise<number>;
  mouseoutLastElement(): void;
  style(css: string, mode?: string): void;
  feedkeys(keys: string): void;
};

function placeHintsHost(host: HTMLElement): void {
  let topLayerElement: HTMLElement | null = document.querySelector("dialog");
  if (!topLayerElement || !isElementDrawn(topLayerElement)) {
    topLayerElement = document.documentElement;
  }
  topLayerElement.appendChild(host);
}

const CLICKING_MARK = "surfingkeys--hints--clicking";

function takeMarkedElements(): Element[] {
  const marked = listElements(
    document.documentElement,
    NodeFilter.SHOW_ELEMENT,
    (n): n is Element => n instanceof Element && n.classList.contains(CLICKING_MARK),
  );
  marked.forEach((element) => {
    element.classList.remove(CLICKING_MARK);
  });
  return marked;
}

function createRegionalHints(clipboard: ClipboardLike): RegionalHintsMode {
  const mode = new ModeHandle("RegionalHints");
  const mappings = new Trie();
  const keymap = createKeymap(() => mappings);

  const regionalHintsHost = document.createElement("div");
  regionalHintsHost.className = "surfingkeys_hints_host";
  regionalHintsHost.attachShadow({ mode: "open" });
  const hintsStyle = createElementWithContent(
    "style",
    `
div.menu {
    font-size: 14px;
    color: #fff;
}
div.menu-item {
    display: inline-block;
    padding: 4px;
    margin: 4px;
    background: #454545;
    box-shadow: inset 0 -1px 0 #bbb;
    border-radius: 3px;
    font-size: 14px;
}
kbd {
    white-space: nowrap;
    display: inline-block;
    padding: 3px 5px;
    font: 14px Consolas, "Liberation Mono", Menlo, Courier, monospace;
    line-height: 10px;
    vertical-align: middle;
    border: solid 1px #ccc;
    border-bottom-color: #bbb;
    border-radius: 3px;
    box-shadow: inset 0 -1px 0 #bbb;
    margin-right: 4px;
}
`,
  );
  regionalHintsHost.shadowRoot!.appendChild(hintsStyle);

  mappings.add(KeyboardUtils.encodeKeystroke("<Esc>"), {
    annotation: "Exit regional hints mode",
    group: "regionalHintsMode",
    code: () => {
      mode.exit();
    },
  });

  mappings.add("ct", {
    annotation: "copy text from target element",
    group: "regionalHintsMode",
    code: () => {
      clipboard.write(hintLink.get(overlay!).innerText);
    },
  });

  mappings.add("ch", {
    annotation: "copy html from target element",
    group: "regionalHintsMode",
    code: () => {
      clipboard.write(hintLink.get(overlay!).innerHTML);
    },
  });

  mappings.add("d", {
    annotation: "delete target element",
    group: "regionalHintsMode",
    code: () => {
      hintLink.get(overlay!).remove();
      mode.exit();
    },
  });

  const menu = createElementWithContent("div", "", { class: "menu" });
  getAnnotations(mappings).forEach((b) => {
    const menuItem = createElementWithContent("div", "", { class: "menu-item" });
    menuItem.appendChild(
      createElementWithContent("kbd", htmlEncode(KeyboardUtils.decodeKeystroke(b.word))),
    );
    menuItem.appendChild(createElementWithContent("span", String(b.annotation ?? "")));
    menu.appendChild(menuItem);
  });

  mode.addEventListener("keydown", (event) => {
    keymap.handleKey(event);
  });

  let overlay: HTMLElement | null = null;
  mode.onExit = () => {
    overlay?.remove();
    regionalHintsHost.remove();
  };
  const attach = (elm: HTMLElement): void => {
    if (overlay) overlay.remove();
    overlay = elm;
    regionalHintsHost.shadowRoot!.appendChild(overlay);
    placeHintsHost(regionalHintsHost);
    overlay.appendChild(menu);
    mode.enter();
  };
  const onScrollStarted = (): void => {
    if (!document.documentElement.contains(regionalHintsHost)) {
      return;
    }
    overlay!.style.display = "none";
  };
  const onScrollDone = (): void => {
    const be = hintLink.get(overlay!).getBoundingClientRect();
    overlay!.style.top = be.top + "px";
    overlay!.style.left = be.left + "px";
    overlay!.style.display = "";
  };

  scrollHooks.set(mode, { onScrollStarted, onScrollDone });

  const self: RegionalHintsMode = { attach };

  return self;
}

function createHints(insert: InsertLike, normal: NormalLike, clipboard: ClipboardLike): HintsMode {
  const mode = new ModeHandle("Hints");
  const hintsHost = document.createElement("div");
  hintsHost.className = "surfingkeys_hints_host";
  hintsHost.attachShadow({ mode: "open" });
  const hintsStyle = createElementWithContent(
    "style",
    `
div {
    position: absolute;
    display: block;
    font-size: 8pt;
    font-weight: bold;
    padding: 0px 2px 0px 2px;
    background: -webkit-gradient(linear, left top, left bottom, color-stop(0%,#FFF785), color-stop(100%,#FFC542));
    color: #000;
    border: solid 1px #C38A22;
    border-radius: 3px;
    box-shadow: 0px 3px 7px 0px rgba(0, 0, 0, 0.3);
    width: auto;
}
div:empty {
    display: none;
}
[mode=text] div {
    background: -webkit-gradient(linear, left top, left bottom, color-stop(0%,#aaa), color-stop(100%,#fff));
}
div.hint-scrollable {
    background: rgba(170, 170, 255, 0.85);
}
[mode=text] div.begin {
    color: #00f;
}
[mode=input] mask {
    background: rgba(255, 217, 0, 0.25);
}
[mode=input] mask.activeInput {
    background: rgba(0, 0, 255, 0.25);
}`,
  );
  hintsStyle.onload = () => {
    const height =
      Math.floor(document.documentElement.scrollTop + document.documentElement.clientHeight) - 1;
    const width =
      Math.floor(document.documentElement.scrollLeft + document.documentElement.clientWidth) - 1;

    hintsHost.style.height = `${height}px`;
    hintsHost.style.width = `${width}px`;
  };

  hintsHost.shadowRoot!.appendChild(hintsStyle);
  const regionalHints = createRegionalHints(clipboard);

  let numeric = false;
  /**
   * Use digits as hint label, with it set you could type text to filter links, this API is to
   * replace original setting like `Hints.numericHints = true;`.
   *
   * @example
   *   Hints.setNumeric();
   *
   * @name Hints.setNumeric
   */
  const setNumeric = (): void => {
    numeric = true;
  };
  let characters = "asdfgqwertzxcvb";
  /**
   * Set characters for generating hints, this API is to replace original setting like
   * `Hints.characters = "asdgqwertzxcvb";`.
   *
   * @example
   *   Hints.setCharacters("asdgqwertzxcvb");
   *
   * @param {string} characters The characters for generating hints.
   * @throws {RangeError} If the characters do not stay two or more distinct ones once uppercased,
   *   which is what labels are drawn from.
   * @name Hints.setCharacters
   */
  const setCharacters = (chars: string): void => {
    const labels = [...chars.toUpperCase()];
    if (
      labels.length !== [...chars].length ||
      new Set(labels).size !== labels.length ||
      labels.length < 2
    ) {
      throw new RangeError(
        `Hints characters must be two or more that stay distinct once uppercased, got ${JSON.stringify(chars)}`,
      );
    }
    characters = chars;
  };
  const getCharacters = (): string => {
    return characters;
  };

  mode.addEventListener("keydown", (event) => {
    event.sk_stopPropagation = true;
    const eventShiftKey = "shiftKey" in event && Boolean(event.shiftKey);

    let ai = holder.querySelector<HTMLElement>("[mode=input]>mask.activeInput");
    if (ai !== null) {
      const masks = holder.querySelectorAll<HTMLElement>("mask");
      let elm = hintLink.get(ai);
      if (isSpecialKeyOf("<Esc>", event.sk_keyName ?? "")) {
        elm.blur();
        hide();
      } else if (event.keyCode === KeyboardUtils.keyCodes["tab"]) {
        ai.classList.remove("activeInput");
        lastCreateAttrs.activeInput =
          (lastCreateAttrs.activeInput! + (eventShiftKey ? -1 : 1) + masks.length) % masks.length;
        ai = masks[lastCreateAttrs.activeInput]!;
        ai.classList.add("activeInput");

        elm = hintLink.get(ai);
        elm.focus();
      } else if (event.keyCode !== KeyboardUtils.keyCodes["shiftKey"]) {
        event.sk_stopPropagation = false;
        hide();
        insert.enter(elm);
      }
      return;
    }

    const hints = holder.querySelectorAll("div");
    if (isSpecialKeyOf("<Esc>", event.sk_keyName ?? "")) {
      hide();
    } else if (event.keyCode === KeyboardUtils.keyCodes["space"]) {
      holder.style.display = "none";
    } else if (event.keyCode === KeyboardUtils.keyCodes["shiftKey"]) {
      flip();
    } else if (hints.length > 0) {
      if (event.keyCode === KeyboardUtils.keyCodes["backspace"]) {
        if (prefix.length > 0) {
          prefix = prefix.slice(0, -1);
          handleHint(event);
        } else if (textFilter.length > 0) {
          textFilter = textFilter.slice(0, -1);
          refreshByTextFilter();
        }
      } else {
        const key = event.sk_keyName ?? "";
        if (isCapital(key)) {
          shiftKey = true;
        }
        if (key !== "") {
          if (numeric) {
            if (key >= "0" && key <= "9") {
              prefix += key;
            } else {
              textFilter += key;
              refreshByTextFilter();
            }
            handleHint(event);
          } else if (characters.toLowerCase().includes(key.toLowerCase())) {
            prefix = prefix + key.toUpperCase();
            handleHint(event);
          } else {
            if (normal.isScrollKeyInHints(key)) {
              // pass on the key to normal mode to scroll page.
              event.sk_stopPropagation = false;
            } else {
              hide();
            }
          }
        }
      }
    } else if (normal.isScrollKeyInHints(event.sk_keyName ?? "")) {
      event.sk_stopPropagation = false;
    }
  });
  mode.addEventListener("keyup", (event) => {
    if (event.keyCode === KeyboardUtils.keyCodes["space"]) {
      holder.style.display = "";
    }
  });

  /**
   * The default `onHintKey` implementation.
   *
   * @example
   *   mapkey(
   *     "q",
   *     function () {
   *       Hints.create("div.media_box img", Hints.dispatchMouseClick);
   *     },
   *     { annotation: "click on images", domain: /weibo.com/i },
   *   );
   *
   * @param {HTMLElement} element The element for which the pressed hint is targeted.
   * @name Hints.dispatchMouseClick
   * @see Hints.create
   */
  // The hint target is polymorphic; see the HintsMode type for why this is `any`.
  // eslint-disable-next-line typescript/no-explicit-any
  const dispatchMouseClick = (element: any): void => {
    if (isEditable(element)) {
      mode.exit();
      normal.passFocus(true);
      element.focus();
      insert.enter(element);
    } else {
      if (!behaviours.multipleHits) {
        mode.exit();
      }
      let tabbed = behaviours.tabbed,
        active = behaviours.active;
      if (behaviours.multipleHits) {
        const href = element.getAttribute("href");
        if (href !== null && href !== "#") {
          tabbed = true;
          active = false;
        }
      }

      const mouseEventModifiers: {
        ctrlKey?: boolean | undefined;
        altKey?: boolean | undefined;
        shiftKey?: boolean | undefined;
        metaKey?: boolean | undefined;
      } = { shiftKey: shiftKey || active };
      if (shiftKey && conf.hintShiftNonActive) {
        tabbed = true;
        mouseEventModifiers.shiftKey = false;
      }
      if (tabbed) {
        const modKey = navigator.platform.includes("Mac") ? "metaKey" : "ctrlKey";
        mouseEventModifiers[modKey] = true;
      }
      // Reading behaviours once the flash is over would click, as hide() has reset them by then.
      const { mouseEvents } = behaviours;
      flashPressedLink(element, () => {
        {
          self.mouseoutLastElement();
          dispatchMouseEvent(element, mouseEvents, mouseEventModifiers);
          dispatchSKEvent("observer", ["turnOn"]);
          lastMouseTarget = element;
          if (
            conf.disabledOnActiveElementPattern &&
            document.activeElement?.matches(conf.disabledOnActiveElementPattern)
          ) {
            setTimeout(() => {
              normal.disable(true);
            }, 100);
          }
        }

        if (behaviours.multipleHits) {
          setTimeout(resetHints, 300);
        }
      });
    }
  };

  const MOUSE_EVENTS = [
    "mouseover",
    "pointerdown",
    "mousedown",
    "pointerup",
    "mouseup",
    "click",
    "focus",
    "focusin",
  ];
  let prefix = "";
  let textFilter = "";
  let lastMouseTarget: Element | null = null;
  let behaviours: Behaviours = {
    mouseEvents: MOUSE_EVENTS,
  };
  const holder = createElementWithContent("section", "", {
    style: "display: block; opacity: 1;",
  });
  let shiftKey = false;
  let lastCreateAttrs: { activeInput?: number; [key: string]: unknown } = {};
  // Holds a caller-provided onHintKey typed for its own hint target shape (see create()'s parameter).
  // eslint-disable-next-line typescript/no-explicit-any
  let lastOnHintKey: ((element: any) => void) | null = dispatchMouseClick;
  let lastCssSelector: string | Element[] | RegExp = "";

  function isCapital(key: string): boolean {
    return (
      key === key.toUpperCase() && key !== key.toLowerCase()
      // in case key is a symbol or special character
    );
  }

  function getZIndex(node: Node | null): number {
    let z = 0;
    do {
      if (node instanceof Element) {
        const i = Number.parseInt(getComputedStyle(node).getPropertyValue("z-index"));
        z += Number.isNaN(i) || i < 0 ? 0 : i;
      }
      node = node!.parentNode;
    } while (
      node &&
      node !== document.body &&
      node !== document &&
      node.nodeType !== node.DOCUMENT_FRAGMENT_NODE
    );
    return z;
  }

  function handleHint(evt?: Event & { keyCode?: number }): void {
    const hints = holder.querySelectorAll<HTMLElement>("div:not(:empty)");
    const hintState = refreshHints(hints, prefix);
    // The matched hint payload is polymorphic (element, text-anchor array, or label) and branched on
    // below via constructor checks; it is handed to the caller's onHintKey typed for that shape.
    // eslint-disable-next-line typescript/no-explicit-any
    const elm: any = hintState.matched;
    if (elm) {
      normal.appendKeysForRepeat("Hints", prefix);
      if (typeof lastOnHintKey === "function") {
        if (behaviours.regionalHints) {
          setTimeout(() => {
            const overlay = createOverlay(elm, skColorIndices.get(elm)!, "99");
            hintLink.set(overlay, elm);
            regionalHints.attach(overlay);
          }, 10);
        } else {
          lastOnHintKey(elm);
        }
      } else {
        if (elm.constructor.name === "Array") {
          const target = elm[0];
          // remove Text Node from elm as it cannot be transitted across JS scope
          elm[0] = "__EVENT_TARGET__";
          dispatchSKEvent("user", ["onHintClicked", elm], target);
        } else {
          dispatchSKEvent("user", ["onHintClicked", shiftKey], elm);
        }
      }
      if (behaviours.multipleHits) {
        prefix = "";
        shiftKey = false;
        refreshHints(hints, prefix);
      } else {
        hide();
      }
    } else if (hintState.candidates === 0) {
      hide();
    }
    if (evt) {
      suppressKeyUp(evt.keyCode!);
      evt.stopImmediatePropagation();
      evt.preventDefault();
    }
  }

  function refreshByTextFilter(): void {
    let hints = Array.from(holder.querySelectorAll<HTMLElement>("div"));
    if (textFilter.length > 0) {
      hints = hints.filter((hint) => {
        hintLabel.set(hint, "");
        setSanitizedContent(hint, "");
        const e = hintLink.get(hint);
        let text = e.innerText;
        if (text == null) {
          text = e[0] ? e[0].textContent : "";
        }
        return text.includes(textFilter);
      });
    }
    const hintLabels = self.genLabels(hints.length);
    hints.forEach((e, i) => {
      const label = hintLabels[i] ?? "";
      hintLabel.set(e, label);
      setSanitizedContent(e, label);
    });
  }

  function hide(): void {
    // To reset default behaviours here is necessary, as some hint my be hit without creation.
    behaviours = {
      mouseEvents: MOUSE_EVENTS,
    };
    document.querySelectorAll(".surfingkeys--hints--creating").forEach((el) => {
      el.classList.remove("surfingkeys--hints--creating");
    });
    setSanitizedContent(holder, "");
    holder.remove();
    hintsHost.remove();
    prefix = "";
    textFilter = "";
    shiftKey = false;
    mode.exit();
  }

  function flip(): void {
    const hints = holder.querySelectorAll<HTMLElement>("div");
    const firstHint = hints[0];
    if (firstHint && firstHint.style.zIndex == zIndices.get(firstHint)) {
      hints.forEach((hint, i) => {
        const z = Number.parseInt(hint.style.zIndex);
        hint.style.zIndex = String(hints.length - i + 2_147_483_000 - z);
      });
    } else {
      hints.forEach((hint) => {
        hint.style.zIndex = zIndices.get(hint)!;
      });
    }
  }

  function resetHints(): void {
    if (getCurrentMode() !== mode || !document.documentElement.contains(hintsHost)) {
      return;
    }
    const start = Date.now();
    const found = createHintsImpl(lastCssSelector, lastCreateAttrs);
    if (found > 0) {
      mode.statusLine += " - " + (Date.now() - start) + "ms / " + found;
      showModeStatus();
    }
  }

  function walkPageUrl(step: number): boolean {
    for (const re of conf.pageUrlRegex) {
      if (re == null) {
        continue;
      }
      const numbers = window.location.href.match(re);
      if (!numbers || numbers.length !== 4) {
        continue;
      }
      const prefix = numbers[1];
      const middle = numbers[2];
      const suffix = numbers[3];
      if (prefix == null || middle == null || suffix == null) {
        continue;
      }
      const currentNumber = Number.parseInt(middle);
      if (currentNumber < 0xff_ff_ff_ff) {
        window.location.href = prefix + (currentNumber + step) + suffix;
        return true;
      }
    }
    return false;
  }

  function uniqueLinks(links: Element[]): Element[] {
    const unique: Record<string, Element> = {};
    links.forEach((link) => {
      const href = link.getAttribute("href");
      if (href && !unique[href]) {
        unique[href] = link;
      }
    });
    return Object.values(unique);
  }

  /**
   * Click element or create hints for elements to click.
   *
   * @example
   *   mapkey(
   *     "zz",
   *     function () {
   *       Hints.click(document.querySelectorAll("#less-replies:not([hidden])"), true);
   *     },
   *     { annotation: "Hide replies" },
   *   );
   *
   * @param links `string or array of HTMLElement`, click on it if there is only one in the array or
   *   `force` parameter is true, otherwise hints will be generated for them. If `links` is a
   *   string, it will be used as css selector for `getClickableElements`.
   * @param {boolean} [force=false] Force to click the first input element whether there are more
   *   than one elements in `links` or not. Default is `false`
   * @name Hints.click
   */
  const click = (links: string | Element[], force?: boolean): void => {
    let list: Element[];
    if (links === `.${CLICKING_MARK}`) {
      // getClickableElements would drop the marked elements that have no pointer cursor.
      list = takeMarkedElements().filter(
        (element) =>
          isElementDrawn(element) &&
          element.checkVisibility({ visibilityProperty: true }) &&
          getComputedStyle(element).pointerEvents !== "none",
      );
    } else {
      list = typeof links === "string" ? getClickableElements(links) : links;
    }
    if (list.length > 1) {
      if (force) {
        list.forEach((u) => {
          self.dispatchMouseClick(u);
        });
      } else {
        self.create(list, self.dispatchMouseClick);
      }
    } else if (list.length === 1) {
      self.dispatchMouseClick(list[0]);
    }
  };

  const previousPage = (): boolean => {
    const prevLinks = uniqueLinks(getClickableElements("[rel=prev]", conf.prevLinkRegex));
    if (prevLinks.length) {
      self.click(prevLinks);
      return true;
    } else {
      return walkPageUrl(-1);
    }
  };

  const nextPage = (): boolean => {
    const nextLinks = uniqueLinks(getClickableElements("[rel=next]", conf.nextLinkRegex));
    if (nextLinks.length) {
      self.click(nextLinks);
      return true;
    } else {
      return walkPageUrl(1);
    }
  };

  const onScrollStarted = (): void => {
    if (!document.documentElement.contains(hintsHost)) {
      return;
    }
    setSanitizedContent(holder, "");
    holder.remove();
    prefix = "";
  };

  const onScrollDone = resetHints;

  initSKFunctionListener(
    "hints",
    {
      scrollStarted: () => {
        const current = getCurrentMode();
        if (current) scrollHooks.get(current)?.onScrollStarted();
      },
      scrollDone: () => {
        const current = getCurrentMode();
        if (current) scrollHooks.get(current)?.onScrollDone();
      },
      topBoundaryHit: previousPage,
      bottomBoundaryHit: nextPage,
      dispatchMouseClick,
    },
    true,
  );

  const genLabels = (total: number): string[] => {
    const chars = [...characters.toUpperCase()];
    // One character extends the frontier by exactly the entry it consumes, so the loop below would
    // never reach `total`. setCharacters turns such a set away, and this keeps a hang out of reach
    // of anything that assigns `characters` without going through it.
    if (chars.length < 2) {
      return chars.slice(0, total);
    }
    let hints = [""];
    let offset = 0;
    while (hints.length - offset < total || offset == 0) {
      const p = hints[offset++];
      if (p == null) {
        break;
      }
      for (const char of chars) {
        hints.push(p + char);
      }
    }
    hints = hints.slice(offset, offset + total);
    return hints;
  };

  const coordinate = (): { top: number; left: number } => {
    const link = createElementWithContent("div", "A", { style: "top: 0; left: 0;" });
    holder.prepend(link);
    hintsHost.shadowRoot!.appendChild(holder);
    const bounds = link.getBoundingClientRect();
    const ret = {
      top: bounds.top + window.pageYOffset - document.documentElement.clientTop,
      left: bounds.left + window.pageXOffset - document.documentElement.clientLeft,
    };
    setSanitizedContent(holder, "");
    holder.remove();
    return ret;
  };

  function initHolder(mode: string): void {
    setSanitizedContent(holder, "");
    holder.setAttribute("mode", mode);
    holder.style.display = "";
  }

  function createOverlay(e: Element, i: number, alpha: string): HTMLElement {
    skColorIndices.set(e, i);

    const be = e.getBoundingClientRect();
    const z = getZIndex(e);

    const frame = document.createElement("mask");
    frame.style.position = "fixed";
    frame.style.top = be.top + "px";
    frame.style.left = be.left + "px";
    frame.style.width = be.width - 4 + "px";
    frame.style.height = be.height - 4 + "px";
    frame.style.zIndex = String(z + 9999);
    frame.style.background = getColor(i) + alpha;
    frame.style.border = `2px solid ${getColor(i)}`;
    return frame;
  }

  function placeHints(elements: Element[]): void {
    initHolder("click");
    const hintLabels = self.genLabels(elements.length);
    const origin = self.coordinate();
    const style = createElementWithContent("style", styleForClick);
    holder.prepend(style);
    if (behaviours.regionalHints) {
      elements.forEach((e, i) => {
        holder.append(createOverlay(e, i, "33"));
      });
    }

    let lastTop = -1,
      lastLeft = -1;
    const links = elements.map((elm, i) => {
      const r = getRealRect(elm),
        z = getZIndex(elm);
      let left;
      const width = Math.min(r.width, window.innerWidth);
      if (conf.hintAlign === "right") {
        left = window.pageXOffset + r.left - origin.left + width;
      } else if (conf.hintAlign === "left") {
        left = window.pageXOffset + r.left - origin.left;
      } else {
        left = window.pageXOffset + r.left - origin.left + width / 2;
      }
      if (left < window.pageXOffset) {
        left = window.pageXOffset;
      } else if (left + 32 > window.pageXOffset + window.innerWidth) {
        left = window.pageXOffset + window.innerWidth - 32;
      }
      const link = createElementWithContent("div", hintLabels[i] ?? "");
      if (elm instanceof HTMLElement && elm.dataset["hint_scrollable"]) {
        link.classList.add("hint-scrollable");
      }
      let lTop = Math.max(r.top + window.pageYOffset - origin.top, 0);
      if (lTop === lastTop && Math.abs(left - lastLeft) < 20) {
        left += 20 - Math.abs(left - lastLeft);
      } else if (left === lastLeft && Math.abs(lTop - lastTop) < 20) {
        lTop += 20 - Math.abs(lTop - lastTop);
      }
      link.style.top = lTop + "px";
      link.style.left = left + "px";
      link.style.zIndex = String(z + 9999);
      if (behaviours.regionalHints) {
        link.style.background = getColor(i);
      }
      zIndices.set(link, link.style.zIndex);
      hintLabel.set(link, hintLabels[i] ?? "");
      hintLink.set(link, elm);

      lastTop = lTop;
      lastLeft = left;
      return link;
    });
    links.forEach((link) => {
      holder.appendChild(link);
    });
    const hints = holder.querySelectorAll("div");
    const firstHint = hints[0];
    if (firstHint != null) {
      let previousRect = getRealRect(firstHint);
      for (let i = 1; i < hints.length; i++) {
        const h = hints[i];
        if (h == null) {
          continue;
        }
        const currentRect = getRealRect(h);
        if (
          currentRect.top === previousRect.top &&
          Math.abs(currentRect.left - previousRect.left) < previousRect.width
        ) {
          h.style.top = h.offsetTop + h.offsetHeight + "px";
        }
        previousRect = getRealRect(h);
      }
    }
    hintsHost.shadowRoot!.appendChild(holder);
  }

  function createHintsForElements(elements: Element[], attrs?: Record<string, unknown>): number {
    attrs = attrs || {};
    for (const attr in attrs) {
      behaviours[attr] = attrs[attr];
    }
    const statusLine = attrs["statusLine"];
    mode.statusLine = (typeof statusLine === "string" && statusLine) || "Hints to click";

    const filtered = filterInvisibleElements(elements);
    if (filtered.length > 0) {
      placeHints(filtered);
    }
    return filtered.length;
  }

  function createHintsForClick(
    cssSelector: string | Element[],
    attrs?: Record<string, unknown>,
  ): number {
    mode.statusLine = "Hints to click";

    attrs = attrs || {};
    for (const attr in attrs) {
      behaviours[attr] = attrs[attr];
    }
    let elements: Element[];
    if (cssSelector === "") {
      elements = getVisibleElements((e, v) => {
        if (isElementClickable(e)) {
          v.push(e);
        }
      });
      elements = filterOverlapElements(elements);
    } else if (Array.isArray(cssSelector)) {
      elements = filterInvisibleElements(cssSelector);
    } else {
      elements = getVisibleElements((e, v) => {
        const disabled = "disabled" in e && Boolean(e.disabled);
        const readOnly = "readOnly" in e && Boolean(e.readOnly);
        if (e.matches(cssSelector) && !disabled && !readOnly) {
          v.push(e);
        }
      });
      elements = filterInvisibleElements(elements);
      elements = filterOverlapElements(elements);
    }

    if (elements.length > 0) {
      placeHints(elements);
    }

    return elements.length;
  }

  function createHintsForTextNode(regex: RegExp, attrs?: Record<string, unknown>): number {
    for (const attr in attrs) {
      behaviours[attr] = attrs[attr];
    }
    const statusLine = attrs?.["statusLine"];
    mode.statusLine = (typeof statusLine === "string" && statusLine) || "Hints to select text";

    const visible = getVisibleElements((e, v) => {
      const children = e.childNodes;
      for (let i = 0, len = children.length; i < len; i++) {
        const node = children[i];
        if (node instanceof Text && node.data.length > 0) {
          v.push(e);
          break;
        }
      }
    });
    const textNodes: Text[] = visible.flatMap((e) => {
      const children = e.childNodes;
      const textChildren: Text[] = [];
      for (let i = 0, len = children.length; i < len; i++) {
        const node = children[i];
        if (node instanceof Text && node.data.trim().length > 1) {
          textChildren.push(node);
        }
      }
      return textChildren;
    });

    let positions: [Text, number, string][];
    if (!regex.flags.includes("g")) {
      positions = textNodes.map((e) => {
        return [e, 0, ""];
      });
    } else {
      positions = [];
      for (const e of textNodes) {
        let match;
        while ((match = regex.exec(e.data)) != null) {
          positions.push([e, match.index, match[0]]);
        }
      }
    }

    const elements = positions
      .map((e) => {
        const pos = getTextNodePos(e[0], e[1]);
        let caretViewport: number[] = [0, 0, window.innerHeight, window.innerWidth];
        if (conf.caretViewport && conf.caretViewport.length === 4) {
          caretViewport = conf.caretViewport;
        }
        const [topMin, leftMin, topMax, leftMax] = caretViewport;
        if (
          topMin == null ||
          leftMin == null ||
          topMax == null ||
          leftMax == null ||
          e[0].data.trim().length === 0 ||
          pos.top < topMin ||
          pos.left < leftMin ||
          pos.top > topMax ||
          pos.left > leftMax
        ) {
          return null;
        } else {
          const z = getZIndex(e[0].parentNode);
          const link: HTMLElement = document.createElement("div");
          if (e[1] === 0) {
            link.className = "begin";
          }
          link.style.position = "fixed";
          link.style.top = pos.top + "px";
          link.style.left = pos.left + "px";
          link.style.zIndex = String(z + 9999);
          zIndices.set(link, link.style.zIndex);
          hintLink.set(link, e);
          return link;
        }
      })
      .filter((e): e is HTMLElement => e !== null);
    if (document.getSelection()!.anchorNode) {
      document.getSelection()!.collapseToStart();
    }

    if (elements.length > 0) {
      initHolder("text");
      const hintLabels = self.genLabels(elements.length);
      elements.forEach((e, i) => {
        const label = hintLabels[i] ?? "";
        hintLabel.set(e, label);
        setSanitizedContent(e, label);
        holder.append(e);
      });

      const style = createElementWithContent("style", styleForText);
      holder.prepend(style);
      hintsHost.shadowRoot!.appendChild(holder);
    }

    return elements.length;
  }

  function createHintsImpl(
    cssSelector: string | Element[] | RegExp,
    attrs?: Record<string, unknown>,
  ): number {
    placeHintsHost(hintsHost);
    if (cssSelector instanceof RegExp) {
      return createHintsForTextNode(cssSelector, attrs);
    } else if (Array.isArray(cssSelector)) {
      return createHintsForElements(cssSelector, attrs);
    }
    return createHintsForClick(cssSelector, attrs);
  }

  const createInputLayer = (): void => {
    placeHintsHost(hintsHost);
    const cssSelector = getCssSelectorsOfEditable();

    let elements: HTMLElement[] = getVisibleElements((e, v) => {
      if (
        e instanceof HTMLInputElement &&
        e.matches(cssSelector) &&
        !e.disabled &&
        !e.readOnly &&
        (e.type === "text" || e.type === "email" || e.type === "search" || e.type === "password")
      ) {
        v.push(e);
      }
    });

    if (elements.length === 0 && document.querySelector(cssSelector) !== null) {
      document.querySelector(cssSelector)!.scrollIntoView();
      elements = getVisibleElements((e, v) => {
        const disabled = "disabled" in e && Boolean(e.disabled);
        const readOnly = "readOnly" in e && Boolean(e.readOnly);
        if (e instanceof HTMLElement && e.matches(cssSelector) && !disabled && !readOnly) {
          v.push(e);
        }
      });
    }

    if (elements.length > 1) {
      mode.enter();
      initHolder("input");
      elements.forEach((e) => {
        const be = e.getBoundingClientRect();
        const z = getZIndex(e);

        const mask = document.createElement("mask");
        mask.style.position = "fixed";
        mask.style.top = be.top + "px";
        mask.style.left = be.left + "px";
        mask.style.width = be.width + "px";
        mask.style.height = be.height + "px";
        mask.style.zIndex = String(z + 9999);
        hintLink.set(mask, e);
        holder.append(mask);
      });
      hintsHost.shadowRoot!.appendChild(holder);
      lastCreateAttrs.activeInput = 0;
      const ai = holder.querySelector<HTMLElement>("[mode=input]>mask")!;
      ai.classList.add("activeInput");
      normal.passFocus(true);
      hintLink.get(ai).focus();
    } else if (elements.length === 1) {
      const onlyElement = elements[0];
      if (onlyElement) {
        normal.passFocus(true);
        onlyElement.focus();
        insert.enter(onlyElement);
      }
    }
  };

  const getSelector = (): string | Element[] | RegExp => {
    return lastCssSelector;
  };

  /**
   * Create hints for elements to click.
   *
   * @example
   *   mapkey(
   *     "yA",
   *     function () {
   *       Hints.create("*[href]", function (element) {
   *         Clipboard.write("[" + element.innerText + "](" + element.href + ")");
   *       });
   *     },
   *     { annotation: "Copy a link URL to the clipboard", group: "clipboard" },
   *   );
   *
   * @param cssSelector `string or array of HTMLElement`, if `links` is a string, it will be used as
   *   css selector.
   * @param {function} onHintKey A callback function on hint keys pressed.
   * @param {object} [attrs=null] `active`: whether to activate the new tab when a link is opened,
   *   `tabbed`: whether to open a link in a new tab, `multipleHits`: whether to stay in hints mode
   *   after one hint is triggered. Default is `null`
   * @returns {Promise} Which will be resolved how many hints are created.
   * @name Hints.create
   * @see Hints.dispatchMouseClick
   */
  const create = (
    cssSelector: string | Element[] | RegExp,
    // The hint target is polymorphic; see the HintsMode type for why this is `any`.
    // eslint-disable-next-line typescript/no-explicit-any
    onHintKey: ((element: any) => void) | null,
    attrs?: Record<string, unknown>,
  ): Promise<number> => {
    if (numeric) {
      characters = "1234567890";
    }

    // save last used attributes, which will be reused if the user scrolls while the hints are still open
    lastCssSelector = cssSelector;
    lastOnHintKey = onHintKey;
    lastCreateAttrs = attrs || {};

    const start = Date.now();
    const found = createHintsImpl(cssSelector, attrs);
    if (found > (conf.hintExplicit ? 0 : 1)) {
      mode.statusLine += " - " + (Date.now() - start) + "ms / " + found;
      mode.enter();
    } else {
      handleHint();
    }
    dispatchSKEvent("user", ["onHintCreated", found]);
    return new Promise<number>((resolve) => {
      resolve(found);
    });
  };

  const mouseoutLastElement = (): void => {
    if (lastMouseTarget) {
      dispatchMouseEvent(lastMouseTarget, ["mouseout"], {});
      lastMouseTarget = null;
    }
  };

  let styleForText = "",
    styleForClick = "";
  /**
   * Set styles for hints.
   *
   * @example
   *   Hints.style('border: solid 3px #552a48; color:#efe1eb; background: none; background-color: #552a48;');
   *   Hints.style("div{border: solid 3px #707070; color:#efe1eb; background: none; background-color: #707070;} div.begin{color:red;}", "text");
   *
   * @param {string} css Styles for hints.
   * @param {string} [mode=null] Sub mode for hints, use `text` for hints mode to enter visual mode.
   *   Default is `null`
   * @name Hints.style
   */
  const style = (css: string, mode?: string): void => {
    if (!/^div\b/.test(css)) {
      css = `div{${css}}`;
    }

    if (mode === "text") {
      styleForText = css.replaceAll(/\bdiv\b/g, "[mode='text'] div");
    } else {
      styleForClick = css.replaceAll(/\bdiv\b/g, "div");
    }
  };

  const feedkeys = (keys: string): void => {
    setTimeout(() => {
      prefix = keys.toUpperCase();
      handleHint();
    }, 1);
  };

  scrollHooks.set(mode, { onScrollStarted, onScrollDone });

  const self: HintsMode = {
    setNumeric,
    setCharacters,
    getCharacters,
    dispatchMouseClick,
    click,
    previousPage,
    nextPage,
    genLabels,
    coordinate,
    createInputLayer,
    getSelector,
    create,
    mouseoutLastElement,
    style,
    feedkeys,
  };

  return self;
}

export default createHints;
