import { type SkError, chromeRuntimeError } from "@sk/common/result";

import { conf } from "./conf";
import { isAutoFocusMarked, isNewlyCreated, unmarkNewlyCreated } from "./domFlags";
import type { EngineEnv } from "./engineEnv";
import { dispatchSKEvent } from "./events";
import KeyboardUtils from "./keyboardUtils";
import { type Keymap, createKeymap } from "./keymap";
import { ModeHandle, getCurrentMode, showModeStatus, suppressKeyUp } from "./mode";
import { repeatCount } from "./repeatCount";
import { reportError } from "./report";
import { getScrollableElements, hasScroll } from "./scrollDetection";
import { isSpecialKeyOf } from "./specialKeys";
import Trie from "./trie";
import {
  getRealEdit,
  isEditable,
  isElementClickable,
  isElementPartiallyInViewport,
  mapInMode,
  scrollIntoViewIfNeeded,
  showBanner,
  showPopup,
} from "./utils";

type ScrollHelpers = {
  skScrollBy: (x: number, y: number) => unknown;
  smoothScrollBy: (x: number, y: number, d: number) => void;
  safeScroll: (prop: "scrollTop" | "scrollLeft", value: number, increasing: boolean) => boolean;
  lastScrollTop?: number;
  lastScrollLeft?: number;
};

type InsertLike = {
  enter(elm: HTMLElement, keepCursor?: boolean): void;
  exit(): void;
  handleKeydown?(event: Event): void;
};

type DisabledMode = {
  activatedOnElement: boolean;
  enter(priority?: number, reentrant?: boolean): void;
  exit(): void;
};

type LurkMode = {
  name: string;
  mappings: Trie;
  enter(priority?: number, reentrant?: boolean): void;
  isCurrent(): boolean;
};

type PassThroughMode = {
  eventListeners: ModeHandle["eventListeners"];
  name: string;
  readonly statusLine: string | undefined;
  setTimeout(timeout?: number): void;
  enter(): void;
};

type NormalMode = {
  eventListeners: ModeHandle["eventListeners"];
  name: string;
  mappings: Trie;
  keymap: Keymap;
  readonly statusLine: string | undefined;
  enter(): void;
  onExit?(): void;
  passFocus(enabled: boolean): void;
  startLurk(): string;
  revertToLurk(): void;
  getLurkMode(): LurkMode | undefined;
  addLurkMap(newKeystroke: string, oldKeystroke: string): void;
  toggleBlocklist(): void;
  passThrough(timeout?: number): PassThroughMode;
  once(): void;
  scroll(type: string): void;
  refreshScrollableElements(): HTMLElement[];
  addScrollableElement(elm: HTMLElement): void;
  rotateFrame(): void;
  feedkeys(keys: string): void;
  appendKeysForRepeat(mode: string, keys: string): void;
  addVIMark(mark: string, url?: string): void;
  jumpVIMark(mark: string): void;
  moveTab(pos: number): void;
  captureElement(elm: HTMLElement): void;
  highlightElement(elm: Element): void;
  isScrollKeyInHints(key: string): boolean;
  disable(onElement?: boolean): void;
  enable(): void;
};

// document.scrollingElement is null for a frameset body and could be a non-HTML root in an XML
// document. It belongs to this script's own document, so instanceof is realm-safe here.
function htmlScrollingElement(): HTMLElement | null {
  const el = document.scrollingElement;
  return el instanceof HTMLElement ? el : null;
}

function isDisabledElementActive(): boolean {
  const pattern = conf.disabledOnActiveElementPattern;
  return Boolean(pattern && document.activeElement?.matches(pattern));
}

function createDisabled(normal: NormalMode): DisabledMode {
  const mode = new ModeHandle("Disabled");
  mode.statusLine = "";
  mode.priority = 99;

  const self: DisabledMode = {
    activatedOnElement: false,
    enter(priority?: number, reentrant?: boolean): void {
      mode.enter(priority, reentrant);
    },
    exit(): void {
      mode.exit();
    },
  };

  mode.addEventListener("keydown", (event) => {
    event.sk_suppressed = true;
    const keyName = event.sk_keyName ?? "";
    if (self.activatedOnElement && !isDisabledElementActive()) {
      normal.enable();
      self.activatedOnElement = false;
    } else if (isSpecialKeyOf("<Alt-s>", keyName)) {
      normal.toggleBlocklist();
      event.sk_stopPropagation = true;
    }
  });

  return self;
}

function createLurk(normal: NormalMode, notify: EngineEnv["notify"]): LurkMode {
  const mode = new ModeHandle("Lurk");
  const mappings = new Trie();
  const keymap = createKeymap(() => mappings);

  let ephemeralTimer: ReturnType<typeof setTimeout> | undefined;

  function enterNormal() {
    clearTimeout(ephemeralTimer);
    normal.enter();
    if (window === top) {
      notify("setSurfingkeysIcon", {
        status: "enabled",
      });
    }
  }

  mappings.add(KeyboardUtils.encodeKeystroke("<Alt-i>"), {
    annotation: "Enter normal mode",
    group: "lurkMode",
    code: enterNormal,
  });
  mappings.add("p", {
    annotation: "Enter ephemeral normal mode to temporarily enable SurfingKeys",
    group: "lurkMode",
    code: () => {
      enterNormal();
      ephemeralTimer = setTimeout(() => {
        normal.revertToLurk();
      }, 1000);
    },
  });

  mode.addEventListener("keydown", (event) => {
    const realTarget = getRealEdit(event);
    if (!isEditable(realTarget) && event.sk_keyName?.length) {
      keymap.handleKey(event);
      if (event.sk_stopPropagation) {
        suppressKeyUp(event.keyCode!);
      }
    }
  });

  return {
    name: mode.name,
    mappings,
    enter(priority?: number, reentrant?: boolean): void {
      mode.enter(priority, reentrant);
    },
    isCurrent(): boolean {
      return getCurrentMode() === mode;
    },
  };
}

function createPassThrough(): PassThroughMode {
  let autoExit: ReturnType<typeof setTimeout> | undefined;
  let timeoutMs: number | undefined;
  const mode = new ModeHandle("PassThrough");

  const clearAutoExit = (): void => {
    if (autoExit != null) {
      clearTimeout(autoExit);
      autoExit = undefined;
    }
  };

  const armAutoExit = (): void => {
    clearAutoExit();
    if (timeoutMs && timeoutMs > 0) {
      autoExit = setTimeout(() => {
        mode.exit();
      }, timeoutMs);
    }
  };

  mode
    .addEventListener("keydown", (event) => {
      event.sk_suppressed = true;
      if (isSpecialKeyOf("<Esc>", event.sk_keyName ?? "")) {
        mode.exit();
        event.sk_stopPropagation = true;
      } else {
        armAutoExit();
      }
    })
    .addEventListener("mousedown", (event) => {
      event.sk_suppressed = true;
    });
  mode.addEventListener("focus", (event) => {
    event.sk_suppressed = true;
  });

  mode.onEnter = () => {
    armAutoExit();
    if (timeoutMs && timeoutMs > 0) {
      mode.statusLine = `ephemeral(${timeoutMs}ms) pass through`;
    } else {
      mode.statusLine = "pass through";
    }
  };

  // A pending auto-exit timer would otherwise outlive an early <Esc> exit and later fire against a
  // freshly re-entered session, tearing it down mid-use.
  mode.onExit = () => {
    clearAutoExit();
  };

  return {
    eventListeners: mode.eventListeners,
    name: mode.name,
    get statusLine() {
      return mode.statusLine;
    },
    setTimeout(timeout?: number): void {
      timeoutMs = timeout;
    },
    enter(): void {
      mode.enter();
    },
  };
}

function createNormal(insert: InsertLike, env: EngineEnv): NormalMode {
  const { notify, request, isInUIFrame, getExtensionURL } = env;
  const mode = new ModeHandle("Normal");
  const mappings = new Trie();

  let passFocusFlag = false;
  let lurk: LurkMode | undefined = undefined;
  let lurkMaps: [string, string][] | undefined = [];
  let onceFlag = false;
  let keyHeld = 0;
  let scrollNodes: HTMLElement[] | null = null;
  let scrollIndex = 0;
  let lastKeys: string[] | undefined;
  let scrollHelpers = new WeakMap<Element, ScrollHelpers>();

  const keymap = createKeymap(() => self.mappings, {
    enableRepeats: true,
    onKeysExecuted: (keys, meta) => {
      if (!meta.repeatIgnore && keys.length > 1) {
        lastKeys = [keys];
        saveLastKeys();
      }
    },
  });

  const passFocus = (enabled: boolean): void => {
    passFocusFlag = enabled;
  };

  const startLurk = (): string => {
    enable();
    let state = "lurking";
    if (!lurk) {
      mode.exit();
      lurk = createLurk(self, notify);
      lurkMaps!.forEach((lurkMap) => {
        mapInMode(lurk!, { newKeystroke: lurkMap[0], oldKeystroke: lurkMap[1] }, isInUIFrame());
        lurk!.mappings.remove(KeyboardUtils.encodeKeystroke(lurkMap[1]));
      });
      lurkMaps = undefined;
      lurk.enter(0, true);
    } else if (!lurk.isCurrent()) {
      state = "enabled";
    }
    return state;
  };
  const revertToLurk = (): void => {
    // peeking exit to keep modes such hints above normal.
    mode.exit(true);
    if (window === top) {
      notify("setSurfingkeysIcon", {
        status: "lurking",
      });
    }
  };
  const getLurkMode = (): LurkMode | undefined => {
    return lurk;
  };
  const addLurkMap = (newKeystroke: string, oldKeystroke: string): void => {
    lurkMaps!.push([newKeystroke, oldKeystroke]);
  };

  mode.addEventListener("keydown", (event) => {
    const realTarget = getRealEdit(event);
    const keyName = event.sk_keyName ?? "";
    const eventKey = "key" in event && typeof event.key === "string" ? event.key : undefined;
    if (realTarget && isEditable(realTarget) && event.isTrusted) {
      if (isSpecialKeyOf("<Esc>", keyName)) {
        realTarget.blur();
        insert.exit();
      } else {
        if (conf.editableBodyCare && realTarget === document.body && eventKey !== "i") {
          mode.statusLine = "Press i to enter Insert mode";
          conf.showModeStatus = true;
          if (keyName.length) {
            keymap.handleKey(event);
          }
        } else {
          event.sk_stopPropagation =
            conf.editableBodyCare && realTarget === document.body && eventKey === "i";
          if (event.sk_stopPropagation) {
            self.passFocus(true);
            realTarget.focus();
          }

          let newlyCreated: HTMLElement | null = null;
          if (!isElementPartiallyInViewport(realTarget)) {
            let n: HTMLElement | null = realTarget;
            while (n && n !== document.documentElement && !isNewlyCreated(n)) {
              n = n.parentElement;
            }
            newlyCreated = n === document.documentElement ? null : n;
          }
          if (newlyCreated) {
            realTarget.blur();
            unmarkNewlyCreated(newlyCreated);
            keymap.handleKey(event);
          } else {
            // keep cursor where it is
            insert.enter(realTarget, true);
            if (!event.sk_stopPropagation) {
              // Insert now sits above Normal, so leaving this key to the mode stack would skip Insert.
              insert.handleKeydown?.(event);
            }
          }
        }
      }
    } else if (isSpecialKeyOf("<Alt-s>", keyName)) {
      self.toggleBlocklist();
      keymap.finish();
      event.sk_stopPropagation = true;
    } else if (keyName.length) {
      const done = keymap.handleKey(event, () => {
        if (isSpecialKeyOf("<Esc>", keyName) && lurk) {
          self.revertToLurk();
        }
      });
      if (onceFlag && done) {
        onceFlag = false;
        mode.exit();
      }
    }
    if (event.sk_stopPropagation) {
      suppressKeyUp(event.keyCode!);
    }
  });
  mode.addEventListener("blur", () => {
    keyHeld = 0;
  });
  mode.addEventListener("focus", (event) => {
    showModeStatus();
    if (conf.stealFocusOnLoad && !isInUIFrame()) {
      const elm = getRealEdit(event);
      if (elm && isEditable(elm)) {
        if (passFocusFlag || isAutoFocusMarked(elm)) {
          if (!conf.enableAutoFocus) {
            // prevent focus on input only when enableAutoFocus is turned off.
            passFocusFlag = false;
          }
        } else {
          elm.blur();
          event.sk_stopPropagation = true;
        }
      }
    }
  });
  mode.addEventListener("keyup", () => {
    setTimeout(() => {
      keyHeld = 0;
    }, 0);
  });
  mode.addEventListener("mousedown", (event) => {
    // only a click from a human being may focus an input
    if (conf.enableAutoFocus) {
      self.passFocus(true);
    } else {
      self.passFocus(event.isTrusted);
    }

    const realTarget = getRealEdit(event);
    if (realTarget && isEditable(realTarget)) {
      // keep cursor where it is
      insert.enter(realTarget, true);
    } else {
      insert.exit();
    }

    // Checking right away would test the element that is about to lose the focus.
    setTimeout(() => {
      if (isDisabledElementActive()) {
        self.disable(true);
      }
    }, 100);
  });

  const toggleBlocklist = (): void => {
    if (document.location.href.indexOf(getExtensionURL("/")) !== 0) {
      request<{ state: string; blocklist: Record<string, unknown>; url?: string }>(
        "toggleBlocklist",
        {
          blocklistPattern: conf.blocklistPattern || undefined,
        },
      ).then((resp) => {
        if (resp.state === "disabled") {
          if (Object.hasOwn(resp.blocklist, ".*")) {
            showBanner(
              "Surfingkeys is globally disabled, please enable it globally from popup menu.",
              3000,
            );
          } else {
            showBanner("Surfingkeys turned OFF for " + resp.url, 3000);
          }
        } else {
          showBanner("Surfingkeys turned ON for " + resp.url, 3000);
        }
      }, reportError);
    } else {
      showBanner("You could not toggle Surfingkeys on its own pages.", 3000);
    }
  };

  const passThroughMode = createPassThrough();
  /**
   * Enter PassThrough mode.
   *
   * @param {number} [timeout] How many milliseconds to linger in PassThrough mode, to ignore it
   *   will stay in PassThrough mode until an Escape key is pressed.
   * @name Normal.passThrough
   */
  const passThrough = (timeout?: number): PassThroughMode => {
    passThroughMode.setTimeout(timeout);
    passThroughMode.enter();
    return passThroughMode;
  };
  const once = (): void => {
    onceFlag = true;
    mode.enter();
  };
  mappings.add(KeyboardUtils.encodeKeystroke("<Alt-i>"), {
    annotation: "Enter PassThrough mode to temporarily suppress SurfingKeys",
    group: "help",
    code: () => {
      self.passThrough();
    },
  });
  mappings.add("p", {
    annotation: "Enter ephemeral PassThrough mode to temporarily suppress SurfingKeys",
    group: "help",
    code: () => {
      self.passThrough(1000);
    },
  });

  function initScroll(elm: HTMLElement): void {
    const helpers: ScrollHelpers = {
      skScrollBy(x: number, y: number) {
        if (
          conf.smartPageBoundary &&
          (elm === document.scrollingElement ||
            (scrollNodes!.length === 1 && elm === scrollNodes![0]))
        ) {
          if (elm.scrollTop === 0 && y < 0) {
            return dispatchSKEvent("hints", ["topBoundaryHit"]);
          }
          if (elm.scrollHeight - elm.scrollTop <= elm.clientHeight + 1 && y > 0) {
            return dispatchSKEvent("hints", ["bottomBoundaryHit"]);
          }
        }
        if (repeatCount.value > 1) {
          x = repeatCount.value * x;
          y = repeatCount.value * y;
          repeatCount.value = 0;
        }
        if (conf.smoothScroll) {
          const d = Math.max(100, 20 * Math.log(Math.abs(x || y)));
          helpers.smoothScrollBy(x, y, d);
        } else {
          dispatchSKEvent("hints", ["scrollStarted"]);
          elm.scrollBy({
            // "instant" is a valid runtime value the lib types omit.
            behavior: "instant",
            left: x,
            top: y,
          });
          dispatchSKEvent("hints", ["scrollDone"]);
        }
      },
      safeScroll(prop, value, increasing) {
        const clientHeight =
          elm === document.scrollingElement ? window.innerHeight : elm.clientHeight;
        const clientWidth = elm === document.scrollingElement ? window.innerWidth : elm.clientWidth;
        const rangeMin = 0;
        const rangeMax =
          prop === "scrollTop" ? elm.scrollHeight - clientHeight : elm.scrollWidth - clientWidth;
        const boundary = increasing ? rangeMax : rangeMin;
        if (value >= rangeMin && value <= rangeMax) {
          elm[prop] = value;
          return false;
        } else {
          elm[prop] = boundary;
          return true;
        }
      },
      smoothScrollBy(x: number, y: number, d: number) {
        if (!keyHeld) {
          const prop: "scrollTop" | "scrollLeft" = y ? "scrollTop" : "scrollLeft";
          const distance = y || x;
          const duration = d;
          let previousTimestamp = 0;
          let originValue = elm[prop];
          let stepCompleted = false;
          keyHeld = 1;
          const step = (t: number): void => {
            if (previousTimestamp === 0) {
              previousTimestamp = t;
              dispatchSKEvent("hints", ["scrollStarted"]);
              window.requestAnimationFrame(step);
              return;
            }
            const old = elm[prop];
            const delta = ((t - previousTimestamp) * distance) / duration;
            let boundaryHit = false;
            if (Math.abs(old + delta - originValue) >= Math.abs(distance)) {
              stepCompleted = true;
              if (keyHeld > conf.scrollFriction) {
                boundaryHit = helpers.safeScroll(prop, old + delta, distance > 0);
                originValue = elm[prop];
              } else if (keyHeld > 0) {
                keyHeld++;
              } else {
                boundaryHit = helpers.safeScroll(prop, originValue + distance, distance > 0);
              }
            } else {
              boundaryHit = helpers.safeScroll(prop, old + delta, distance > 0);
            }
            previousTimestamp = t;

            if (!keyHeld && (boundaryHit || stepCompleted)) {
              elm.style.scrollBehavior = "";
              dispatchSKEvent("hints", ["scrollDone"]);
            } else {
              window.requestAnimationFrame(step);
            }
          };
          elm.style.scrollBehavior = "auto";
          window.requestAnimationFrame(step);
        }
      },
    };
    scrollHelpers.set(elm, helpers);
  }

  function initScrollIndex(): void {
    if (!scrollNodes || scrollNodes.length === 0) {
      scrollNodes = getScrollableElements();
      scrollNodes.forEach((n) => {
        n.removeEventListener("mousedown", scrollableMousedownHandler);
        n.addEventListener("mousedown", scrollableMousedownHandler);
        n.dataset["hint_scrollable"] = "true";
      });
      scrollIndex = 0;
    }
  }

  function scrollableMousedownHandler(e: MouseEvent): void {
    const n = e.currentTarget;
    const target = e.target;
    if (!(n instanceof HTMLElement) || !(target instanceof HTMLElement)) return;
    if (!n.contains(target)) return;
    let index = scrollNodes!.lastIndexOf(target);
    for (let i = scrollNodes!.length - 1; i >= 0 && index === -1; i--) {
      const scrollNode = scrollNodes![i];
      if (scrollNode != null && scrollNode !== document.body && scrollNode.contains(target)) {
        index = i;
      }
    }
    if (index !== -1) {
      scrollIndex = index;
    }
  }

  const highlightElement = (elm: Element): void => {
    let rect;
    if (document.scrollingElement === elm) {
      rect = {
        top: 0,
        left: 0,
        width: window.innerWidth,
        height: window.innerHeight,
      };
    } else {
      rect = elm.getBoundingClientRect();
    }
    dispatchSKEvent("front", [
      "highlightElement",
      {
        duration: 200,
        rect: {
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
        },
      },
    ]);
  };
  function changeScrollTarget(silent?: boolean): void {
    scrollNodes = getScrollableElements();
    if (scrollNodes.length > 0) {
      scrollIndex = (scrollIndex + 1) % scrollNodes.length;
      const scrollNode = scrollNodes[scrollIndex];
      if (scrollNode != null) {
        scrollIntoViewIfNeeded(scrollNode);
        if (!silent) {
          self.highlightElement(scrollNode);
        }
      }
    }
  }

  const scrollTypeDirections = new Map([
    ["down", "vertical"],
    ["up", "vertical"],
    ["pageDown", "vertical"],
    ["fullPageDown", "vertical"],
    ["pageUp", "vertical"],
    ["fullPageUp", "vertical"],
    ["top", "vertical"],
    ["bottom", "vertical"],
    ["byRatio", "vertical"],
    ["left", "horizontal"],
    ["right", "horizontal"],
    ["leftmost", "horizontal"],
    ["rightmost", "horizontal"],
  ]);

  function canScrollInDirection(elm: HTMLElement, direction: string): boolean {
    const isMainPage = elm === document.scrollingElement || elm === document.body;
    const clientHeight = isMainPage ? window.innerHeight : elm.clientHeight;
    const clientWidth = isMainPage ? window.innerWidth : elm.clientWidth;

    switch (direction) {
      case "vertical": {
        return elm.scrollHeight > clientHeight + 1;
      }
      case "horizontal": {
        return elm.scrollWidth > clientWidth + 1;
      }
      default: {
        return false;
      }
    }
  }

  /**
   * Scroll within current target.
   *
   * @param {string} type Down | up | pageDown | fullPageDown | pageUp | fullPageUp | top | bottom |
   *   left | right | leftmost | rightmost | byRatio
   * @name Normal.scroll
   */
  const scroll = (type: string): void => {
    initScrollIndex();
    let scrollNode = htmlScrollingElement();
    if (scrollNodes!.length > 0) {
      scrollNode = scrollNodes![scrollIndex]!;
      if (scrollNode !== document.scrollingElement && scrollNode !== document.body) {
        const bounds = scrollNode.getBoundingClientRect();
        if (
          bounds.width === 0 ||
          bounds.height === 0 ||
          !isElementPartiallyInViewport(scrollNode) ||
          (!hasScroll(scrollNode, "x", 16) && !hasScroll(scrollNode, "y", 16))
        ) {
          self.refreshScrollableElements();
          scrollNode = scrollNodes![scrollIndex]!;
        }
      }
    }
    if (!scrollNode && !document.scrollingElement && document.body) {
      // to set document.body.style.overflow auto will make document.scrollingElement null
      // set visible to bring it back.
      document.body.style.overflow = "visible";
      scrollNode = htmlScrollingElement();
    }
    if (!scrollNode) {
      // scrollNode could be null on a page with frameset as its body.
      return;
    }

    if (
      conf.scrollFallback &&
      scrollNode !== document.scrollingElement &&
      scrollNode !== document.body
    ) {
      const direction = scrollTypeDirections.get(type);

      if (direction && !canScrollInDirection(scrollNode, direction)) {
        scrollNode = htmlScrollingElement();
        if (!scrollNode && document.body) {
          document.body.style.overflow = "visible";
          scrollNode = htmlScrollingElement();
        }
      }
    }

    if (!scrollNode) {
      return;
    }
    if (!scrollHelpers.has(scrollNode)) {
      initScroll(scrollNode);
    }
    const helpers = scrollHelpers.get(scrollNode)!;
    const size: [number, number] =
      scrollNode === document.scrollingElement
        ? [window.innerWidth, window.innerHeight]
        : [scrollNode.offsetWidth, scrollNode.offsetHeight];
    helpers.lastScrollTop = scrollNode.scrollTop;
    helpers.lastScrollLeft = scrollNode.scrollLeft;
    switch (type) {
      case "down": {
        helpers.skScrollBy(0, conf.scrollStepSize);
        break;
      }
      case "up": {
        helpers.skScrollBy(0, -conf.scrollStepSize);
        break;
      }
      case "pageDown": {
        helpers.skScrollBy(0, Math.round(size[1] / 2));
        break;
      }
      case "fullPageDown": {
        helpers.skScrollBy(0, size[1]);
        break;
      }
      case "pageUp": {
        helpers.skScrollBy(0, -Math.round(size[1] / 2));
        break;
      }
      case "fullPageUp": {
        helpers.skScrollBy(0, -size[1]);
        break;
      }
      case "top": {
        helpers.skScrollBy(0, -scrollNode.scrollTop);
        break;
      }
      case "bottom": {
        helpers.skScrollBy(scrollNode.scrollLeft, scrollNode.scrollHeight - scrollNode.scrollTop);
        break;
      }
      case "left": {
        helpers.skScrollBy(-Math.round(conf.scrollStepSize / 2), 0);
        break;
      }
      case "right": {
        helpers.skScrollBy(Math.round(conf.scrollStepSize / 2), 0);
        break;
      }
      case "leftmost": {
        helpers.skScrollBy(-scrollNode.scrollLeft - 10, 0);
        break;
      }
      case "rightmost": {
        helpers.skScrollBy(scrollNode.scrollWidth - scrollNode.scrollLeft - size[0] + 20, 0);
        break;
      }
      case "byRatio": {
        const y =
          Number.parseInt(String((repeatCount.value * scrollNode.scrollHeight) / 100)) -
          size[1] / 2 -
          scrollNode.scrollTop;
        repeatCount.value = 0;
        helpers.skScrollBy(0, y);
        break;
      }
      default: {
        break;
      }
    }
    dispatchSKEvent("observer", ["turnOff"]);
  };

  const refreshScrollableElements = (): HTMLElement[] => {
    scrollNodes = null;
    initScrollIndex();
    return scrollNodes!;
  };

  const addScrollableElement = (elm: HTMLElement): void => {
    const current = scrollNodes?.[scrollIndex];
    if (
      !scrollNodes ||
      ((current == null || !elm.contains(current)) && !scrollNodes.includes(elm))
    ) {
      initScrollIndex();
      scrollNodes!.push(elm);
      scrollIndex = scrollNodes!.length - 1;
    }
  };

  const rotateFrame = (): void => {
    notify("nextFrame", {
      frameId: window.frameId,
    });
  };

  /**
   * Feed keys into Normal mode.
   *
   * @param {string} keys The keys to be fed into Normal mode.
   * @name Normal.feedkeys
   */
  const feedkeys = (keys: string): void => {
    setTimeout(() => {
      const evt = new Event("keydown");
      for (const char of keys) {
        evt.sk_keyName = char;
        keymap.handleKey(evt);
      }
    }, 1);
  };

  function saveLastKeys(): void {
    notify("localData", {
      data: {
        lastKeys: lastKeys,
      },
    });
  }

  const appendKeysForRepeat = (modeName: string, keys: string): void => {
    if (lastKeys && lastKeys.length > 0) {
      lastKeys.push(`${modeName}\t${keys}`);
      saveLastKeys();
    }
  };

  const addVIMark = (mark: string, url?: string): void => {
    url = url || window.location.href;
    const mo: Record<string, { url: string; scrollLeft: number; scrollTop: number }> = {
      [mark]: {
        url: url,
        scrollLeft: document.scrollingElement!.scrollLeft,
        scrollTop: document.scrollingElement!.scrollTop,
      },
    };
    notify("addVIMark", { mark: mo });
    showBanner(`Mark '${mark}' added for: ${url}.`);
  };

  /**
   * Jump to a vim-like mark.
   *
   * @param {string} mark A vim-like mark.
   * @name Normal.jumpVIMark
   */
  const jumpVIMark = (mark: string): void => {
    if (mark === "'") {
      initScrollIndex();
      if (scrollNodes!.length > 0) {
        const scrollNode = scrollNodes![scrollIndex]!;
        const helpers = scrollHelpers.get(scrollNode);
        if (helpers?.lastScrollTop != null && helpers.lastScrollLeft != null) {
          const currentScrollTop = scrollNode.scrollTop;
          const currentScrollLeft = scrollNode.scrollLeft;
          scrollNode.scrollTop = helpers.lastScrollTop;
          scrollNode.scrollLeft = helpers.lastScrollLeft;
          helpers.lastScrollTop = currentScrollTop;
          helpers.lastScrollLeft = currentScrollLeft;
        }
      }
    } else {
      notify("jumpVIMark", {
        mark: mark,
      });
    }
  };

  const moveTab = (pos: number): void => {
    notify("moveTab", {
      position: pos,
    });
  };

  const captureElement = (elm: HTMLElement): void => {
    request<{ width: number }>("getCaptureSize").then((response) => {
      const scale = response.width / window.innerWidth;

      const scrollBehavior = elm.style.scrollBehavior;
      elm.style.scrollBehavior = "auto";
      elm.scrollTop = 0;
      elm.scrollLeft = 0;
      let lastScrollTop = -1;
      let lastScrollLeft = -1;
      const overflowY = elm.style.overflowY;
      elm.style.overflowY = "hidden";
      const overflowX = elm.style.overflowX;
      elm.style.overflowX = "hidden";
      const borderStyle = elm.style.borderStyle;
      elm.style.borderStyle = "none";
      dispatchSKEvent("front", ["toggleStatus", false]);
      const restore = (): void => {
        dispatchSKEvent("front", ["toggleStatus", true]);
        elm.style.overflowY = overflowY;
        elm.style.overflowX = overflowX;
        elm.style.borderStyle = borderStyle;
        elm.style.scrollBehavior = scrollBehavior;
      };

      let destinationX = 0;
      let destinationY = 0;
      let sourceX: number;
      let sourceY: number;
      let viewportWidth: number;
      let viewportHeight: number;
      const contentHeight = elm.scrollHeight;
      const contentWidth = elm.scrollWidth;
      if (elm === document.scrollingElement) {
        viewportWidth = window.innerWidth;
        viewportHeight = window.innerHeight;
        sourceX = 0;
        sourceY = 0;
      } else {
        const bounds = elm.getBoundingClientRect();
        const visible: [number, number, number, number] = [
          Math.max(bounds.left, 0),
          Math.max(bounds.top, 0),
          Math.min(bounds.right, window.innerWidth),
          Math.min(bounds.bottom, window.innerHeight),
        ];
        viewportWidth = visible[2] - visible[0];
        viewportHeight = visible[3] - visible[1];
        sourceX = visible[0] * scale;
        sourceY = visible[1] * scale;
      }
      const sourceWidth = viewportWidth * scale;
      const sourceHeight = viewportHeight * scale;

      const canvas = document.createElement("canvas");
      canvas.width = contentWidth * scale;
      canvas.height = contentHeight * scale;
      const ctx = canvas.getContext("2d")!;

      const img = document.createElement("img");
      const abort = (error: SkError): void => {
        restore();
        reportError(error);
      };
      const shoot = (): void => {
        request<{ dataUrl?: string; error?: string }>("captureVisibleTab").then(
          ({ dataUrl, error }) => {
            if (dataUrl == null) {
              abort(chromeRuntimeError("captureVisibleTab", error));
            } else {
              img.src = dataUrl;
            }
          },
          abort,
        );
      };

      img.onload = function () {
        ctx.drawImage(
          img,
          sourceX,
          sourceY,
          sourceWidth,
          sourceHeight,
          destinationX,
          destinationY,
          sourceWidth,
          sourceHeight,
        );
        if (lastScrollTop === elm.scrollTop) {
          if (lastScrollLeft === elm.scrollLeft) {
            restore();
            showPopup(`<img src='${canvas.toDataURL("image/png")}' />`);
          } else {
            lastScrollTop = -1;
            elm.scrollTop = 0;
            destinationY = 0;
            lastScrollLeft = elm.scrollLeft;
            elm.scrollLeft = Math.min(elm.scrollLeft + viewportWidth, contentWidth - viewportWidth);
            destinationX = elm.scrollLeft * scale;
            setTimeout(shoot, 1000);
          }
        } else {
          lastScrollTop = elm.scrollTop;
          elm.scrollTop = Math.min(elm.scrollTop + viewportHeight, contentHeight - viewportHeight);
          destinationY = elm.scrollTop * scale;
          setTimeout(shoot, 1000);
        }
      };

      // wait 500 millisecond for keystrokes of Surfingkeys to hide
      setTimeout(shoot, 500);
    }, reportError);
  };

  mappings.add("yG", {
    annotation: "Capture current full page",
    group: "clipboard",
    code: () => {
      const scrollingElement = htmlScrollingElement();
      if (scrollingElement) {
        self.captureElement(scrollingElement);
      }
    },
  });
  mappings.add("yS", {
    annotation: "Capture scrolling element",
    group: "clipboard",
    code: () => {
      let scrollNode = htmlScrollingElement();
      initScrollIndex();
      if (scrollNodes!.length > 0) {
        scrollNode = scrollNodes![scrollIndex]!;
      }
      if (scrollNode) {
        self.captureElement(scrollNode);
      }
    },
  });

  mappings.add("cS", {
    annotation: "Reset scroll target",
    group: "scroll",
    code: () => {
      scrollNodes = null;
      initScrollIndex();
      if (scrollNodes!.length > 0) {
        const scrollNode = scrollNodes![scrollIndex];
        if (scrollNode != null) {
          self.highlightElement(scrollNode);
        }
      }
    },
  });

  // Bound scroll actions that may also be used to scroll in Hints mode.
  const hintScrollCodes = new WeakSet<(...args: string[]) => void>();
  const bindScrollForHints = (action: string): (() => void) => {
    const f = () => scroll(action);
    hintScrollCodes.add(f);
    return f;
  };
  const isScrollKeyInHints = (key: string): boolean => {
    const code = mappings.find(key)?.meta?.code;
    return code != null && hintScrollCodes.has(code);
  };

  mappings.add("e", {
    annotation: "Scroll half page up",
    group: "scroll",
    repeatIgnore: true,
    takesCount: true,
    code: () => scroll("pageUp"),
  });
  mappings.add("U", {
    annotation: "Scroll full page up",
    group: "scroll",
    repeatIgnore: true,
    takesCount: true,
    code: () => scroll("fullPageUp"),
  });
  mappings.add("d", {
    annotation: "Scroll half page down",
    group: "scroll",
    repeatIgnore: true,
    takesCount: true,
    code: () => scroll("pageDown"),
  });
  mappings.add("P", {
    annotation: "Scroll full page down",
    group: "scroll",
    repeatIgnore: true,
    takesCount: true,
    code: () => scroll("fullPageDown"),
  });
  mappings.add("gg", {
    annotation: "Scroll to the top of the page",
    group: "scroll",
    repeatIgnore: true,
    takesCount: true,
    code: () => scroll("top"),
  });
  mappings.add("G", {
    annotation: "Scroll to the bottom of the page",
    group: "scroll",
    repeatIgnore: true,
    takesCount: true,
    code: bindScrollForHints("bottom"),
  });
  mappings.add("j", {
    annotation: "Scroll down",
    group: "scroll",
    repeatIgnore: true,
    takesCount: true,
    code: bindScrollForHints("down"),
  });
  mappings.add("k", {
    annotation: "Scroll up",
    group: "scroll",
    repeatIgnore: true,
    takesCount: true,
    code: bindScrollForHints("up"),
  });
  mappings.add("h", {
    annotation: "Scroll left",
    group: "scroll",
    repeatIgnore: true,
    takesCount: true,
    code: bindScrollForHints("left"),
  });
  mappings.add("l", {
    annotation: "Scroll right",
    group: "scroll",
    repeatIgnore: true,
    takesCount: true,
    code: bindScrollForHints("right"),
  });
  mappings.add("0", {
    annotation: "Scroll all the way to the left",
    group: "scroll",
    repeatIgnore: true,
    takesCount: true,
    code: bindScrollForHints("leftmost"),
  });
  mappings.add("$", {
    annotation: "Scroll all the way to the right",
    group: "scroll",
    repeatIgnore: true,
    takesCount: true,
    code: bindScrollForHints("rightmost"),
  });
  mappings.add("%", {
    annotation: "Scroll to percentage of current page",
    group: "scroll",
    repeatIgnore: true,
    takesCount: true,
    code: () => scroll("byRatio"),
  });
  mappings.add("cs", {
    annotation: "Change scroll target",
    group: "scroll",
    repeatIgnore: true,
    code: () => {
      changeScrollTarget();
    },
  });

  mappings.add("/", {
    annotation: "Find in current page",
    group: "visualMode",
    repeatIgnore: true,
    code: () => {
      dispatchSKEvent("front", ["openFinder"]);
    },
  });

  mappings.add("E", {
    annotation: "Go one tab left",
    group: "tabs",
    repeatIgnore: true,
    takesCount: true,
    code: () => {
      notify("previousTab");
    },
  });
  mappings.add("R", {
    annotation: "Go one tab right",
    group: "tabs",
    repeatIgnore: true,
    takesCount: true,
    code: () => {
      notify("nextTab");
    },
  });

  function onMouseUp(event: MouseEvent): void {
    const target = event.target;
    if (
      target instanceof Element &&
      conf.mouseSelectToQuery.includes(window.origin) &&
      !isElementClickable(target) &&
      !target.matches(".cm-matchhighlight")
    ) {
      // perform inline query after 1 ms
      // to avoid calling on selection collapse
      setTimeout(() => {
        dispatchSKEvent("front", ["querySelectedWord"]);
      }, 1);
    }
  }

  let disabled: DisabledMode | null = null;
  const disable = (onElement?: boolean): void => {
    if (!disabled) {
      disabled = createDisabled(self);
      disabled.enter(0, true);
    }
    disabled.activatedOnElement = !!onElement;
    dispatchSKEvent("observer", ["turnOff"]);
    document.removeEventListener("mouseup", onMouseUp);
  };

  const enable = (): void => {
    if (disabled?.activatedOnElement && isDisabledElementActive()) {
      return;
    }
    if (disabled) {
      disabled.exit();
      disabled = null;
    }
    document.addEventListener("mouseup", onMouseUp);
  };
  enable();

  mode.onExit = () => {
    dispatchSKEvent("observer", ["turnOff"]);
    scrollHelpers = new WeakMap();
  };

  const self: NormalMode = {
    eventListeners: mode.eventListeners,
    name: mode.name,
    get statusLine() {
      return mode.statusLine;
    },
    onExit: mode.onExit,
    enter(): void {
      mode.enter();
    },
    mappings,
    keymap,
    passFocus,
    startLurk,
    revertToLurk,
    getLurkMode,
    addLurkMap,
    toggleBlocklist,
    passThrough,
    once,
    scroll,
    refreshScrollableElements,
    addScrollableElement,
    rotateFrame,
    feedkeys,
    appendKeysForRepeat,
    addVIMark,
    jumpVIMark,
    moveTab,
    captureElement,
    highlightElement,
    isScrollKeyInHints,
    disable,
    enable,
  };

  return self;
}

export default createNormal;
