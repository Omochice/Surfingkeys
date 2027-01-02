import { Result } from "@praha/byethrow";
import { domApiError } from "@sk/common/result";

import { conf } from "./conf";
import type { EngineEnv } from "./engineEnv";
import { dispatchSKEvent } from "./events";
import KeyboardUtils from "./keyboardUtils";
import { getRealEdit, isEditable } from "./utils";

// The hub is module-level rather than a factory, so it receives its env once via initModeHub
// instead of as a constructor argument.
let engineEnv: EngineEnv | undefined;

type StackEvent = Event & { keyCode?: number };

/** Tell the event hub to swallow the next scroll event. */
export function suppressNextScrollEvent(): void {
  suppressScrollEvent++;
}

let modeStack: ModeHandle[] = [];

let eventListenerBeats = 0;
let suppressScrollEvent = 0;
const keysNeedKeyupSuppressed: number[] = [];

// Until the user's settings are applied, key events are buffered rather than handled. Otherwise a
// key pressed during the async settings fetch fires the built-in default mapping instead of the
// user's (possibly overridden) one.
let settingsReady = true;
let bufferedKeyEvents: { name: "keydown" | "keyup"; event: StackEvent }[] = [];
let bufferReleaseTimer: ReturnType<typeof setTimeout> | undefined;
const keydownHeldBack = new Map<number, boolean>();

// Safety net: release the buffer even if userSettingsApplied never arrives (e.g. the background
// never responds), so keys can never be held indefinitely.
const SETTINGS_BUFFER_TIMEOUT_MS = 3000;

const listenedEvents: Record<string, (event: StackEvent) => void> = {
  sentinel: () => {
    eventListenerBeats++;
  },
  keydown: (event) => {
    if (event instanceof KeyboardEvent) {
      event.sk_keyName = KeyboardUtils.getKeyChar(event);
    }
    if (modeStack.length === 0 && window !== top) {
      // Boot the iframe on demand; its handler starts buffering synchronously, so this key falls
      // through to the buffer below instead of firing a default.
      dispatchSKEvent("iframeBoot");
    }
    if (!settingsReady) {
      const keyCode = event.keyCode ?? -1;
      const typing = isTyping(event);
      // Letting the last keydown decide would release a held-back key that repeats into an input.
      keydownHeldBack.set(keyCode, !typing || keydownHeldBack.get(keyCode) === true);
      if (!typing) {
        bufferKeyEvent("keydown", event);
      }
      return;
    }
    handleStack("keydown", event);
  },
  keyup: (event) => {
    if (!settingsReady) {
      const keyCode = event.keyCode ?? -1;
      // Judging a keyup by its own target would replay a keydown that never ends when the focus
      // moves into an input in between.
      const heldBack = keydownHeldBack.get(keyCode) ?? !isTyping(event);
      keydownHeldBack.delete(keyCode);
      if (heldBack) {
        bufferKeyEvent("keyup", event);
      }
      return;
    }
    handleKeyup(event);
  },
  scroll: (event) => {
    handleStack("scroll", event);
    if (suppressScrollEvent > 0) {
      event.stopImmediatePropagation();
      event.preventDefault();
      suppressScrollEvent--;
    }
  },
};

function onAfterHandler(_mode: ModeHandle, event: StackEvent): void {
  if (event.sk_stopPropagation) {
    event.stopImmediatePropagation();
    event.preventDefault();
  }
}

function handleStack(eventName: string, event: StackEvent, cb?: (mode: ModeHandle) => void): void {
  for (const m of modeStack) {
    if (event.sk_stopPropagation) {
      break;
    }
    if (!event.sk_suppressed && Object.hasOwn(m.eventListeners, eventName)) {
      const handler = m.eventListeners[eventName];
      if (handler) {
        handler(event);
        onAfterHandler(m, event);
      }
    }
    if (m.name === "Disabled") {
      break;
    }
    cb?.(m);
  }
}

function handleKeyup(event: StackEvent): void {
  handleStack("keyup", event, () => {
    const i = keysNeedKeyupSuppressed.indexOf(event.keyCode ?? -1);
    if (i !== -1) {
      event.stopImmediatePropagation();
      keysNeedKeyupSuppressed.splice(i, 1);
    }
  });
}

function isTyping(event: StackEvent): boolean {
  const target = getRealEdit(event);
  // Counting an editable body as typing would insert keys that Normal mode owns until `i`.
  return isEditable(target) && !(conf.editableBodyCare && target === document.body);
}

function bufferKeyEvent(name: "keydown" | "keyup", event: StackEvent): void {
  // Stop the browser from acting on the key while it is held; it is replayed on release.
  event.preventDefault();
  event.stopImmediatePropagation();
  bufferedKeyEvents.push({ name, event });
}

/** Stop buffering and replay the held key events in press order. */
export function releaseBufferedKeyEvents(): void {
  if (settingsReady) {
    return;
  }
  if (bufferReleaseTimer !== undefined) {
    clearTimeout(bufferReleaseTimer);
    bufferReleaseTimer = undefined;
  }
  // When released via the safety timeout or a direct call, the once-listener never fired and so is
  // still registered.
  document.removeEventListener("surfingkeys:userSettingsApplied", releaseBufferedKeyEvents);
  settingsReady = true;
  const buffered = bufferedKeyEvents;
  bufferedKeyEvents = [];
  for (const { name, event } of buffered) {
    if (name === "keyup") {
      handleKeyup(event);
    } else {
      handleStack(name, event);
    }
  }
}

/**
 * Start buffering key events until the user's settings are applied; the buffer is released on the
 * userSettingsApplied event or the safety timeout.
 */
export function beginBufferingKeyEvents(): void {
  keydownHeldBack.clear();
  settingsReady = false;
  bufferedKeyEvents = [];
  document.addEventListener("surfingkeys:userSettingsApplied", releaseBufferedKeyEvents, {
    once: true,
  });
  bufferReleaseTimer = setTimeout(releaseBufferedKeyEvents, SETTINGS_BUFFER_TIMEOUT_MS);
}

function init(cb?: () => void): void {
  modeStack = [];
  for (const [evtName, listener] of Object.entries(listenedEvents)) {
    window.addEventListener(evtName, listener, true);
  }
  cb?.();
}

export class ModeHandle {
  name: string;
  statusLine: string | undefined;
  eventListeners: Record<string, (event: StackEvent) => void> = {};
  priority: number | undefined;
  onEnter?: () => void;
  onExit?: (pos?: number) => void;

  constructor(name: string, statusLine?: string) {
    this.name = name;
    this.statusLine = statusLine;
  }

  addEventListener(evtName: string, handler: (event: StackEvent) => void): this {
    this.eventListeners[evtName] = handler;

    if (!Object.hasOwn(listenedEvents, evtName)) {
      const listener = (event: StackEvent): void => {
        handleStack(evtName, event);
      };
      listenedEvents[evtName] = listener;
      window.addEventListener(evtName, listener, true);
    }

    return this;
  }

  enter(priority?: number, reentrant?: boolean): number {
    const pos = modeStack.indexOf(this);
    if (!this.priority) {
      this.priority = priority || modeStack.length;
    }

    if (pos === -1) {
      modeStack.unshift(this);
    } else if (pos > 0) {
      if (reentrant) {
        modeStack = modeStack.slice(pos);
      } else {
        const modeList = modeStack.map((u) => u.name).join(",");
        engineEnv?.reportIssue(
          `Mode ${this.name} pushed into mode stack again.`,
          `Modes in stack: ${modeList}`,
        );
      }
    }

    modeStack.sort((a, b) => {
      const priorityA = a.priority ?? 0;
      const priorityB = b.priority ?? 0;
      if (priorityA < priorityB) return 1;
      if (priorityB < priorityA) return -1;
      return 0;
    });

    this.onEnter?.();

    showModeStatus();
    return pos;
  }

  exit(peek?: boolean): void {
    const pos = modeStack.indexOf(this);
    if (pos !== -1) {
      this.priority = 0;
      if (peek) {
        // A peek exit leaves the modes stacked above this one in place.
        modeStack.splice(pos, 1);
      } else {
        modeStack = modeStack.slice(pos + 1);
      }
    }
    showModeStatus();
    this.onExit?.(pos);
  }
}

/** The mode currently on top of the stack, i.e. the one that sees events first. */
export function getCurrentMode(): ModeHandle | undefined {
  return modeStack[0];
}

/** Suppress the next keyup for `keyCode`, for keys whose keydown was already swallowed. */
export function suppressKeyUp(keyCode: number): void {
  if (!keysNeedKeyupSuppressed.includes(keyCode)) {
    keysNeedKeyupSuppressed.push(keyCode);
  }
}

/**
 * Inject the engine env and install the global window listeners that drive the mode hub. The env is
 * stored synchronously so it is reachable even when init itself is deferred.
 */
export function initModeHub(env: EngineEnv, cb?: () => void): void {
  engineEnv = env;
  // For blank page in frames, we defer init to page loaded
  // as document.write will clear added eventListeners.
  if (
    window.location.href === "about:blank" &&
    window.frameElement &&
    (!document.body || document.body.childElementCount === 0)
  ) {
    window.frameElement.addEventListener("load", () => {
      const r = Result.try({
        try: (): void => init(cb),
        catch: (cause) => domApiError("iframe init", cause),
      });
      if (Result.isFailure(r)) {
        engineEnv?.log("error", "Error on blank iframe loaded: " + String(r.error.cause));
      }
    });
  } else {
    init(cb);
  }
}

/** Push the current top-of-stack mode's status line to the front. */
export function showModeStatus(): void {
  if (document.hasFocus() && modeStack.length) {
    const currentMode = modeStack[0];
    if (currentMode == null) {
      return;
    }
    let statusLine = currentMode.statusLine || (conf.showModeStatus ? currentMode.name : "");
    if (statusLine !== "" && window !== top && engineEnv && !engineEnv.isInUIFrame()) {
      const pathname = window.location.pathname.split("/");
      if (pathname.length) {
        statusLine += " - frame: " + pathname.at(-1);
      }
    }
    dispatchSKEvent("front", ["showStatus", [statusLine]]);
  }
}

/** Probe the sentinel listener and reinstall the hub (then call `onMissing`) if it is gone. */
export function checkEventListener(onMissing: () => void): void {
  const previousState = eventListenerBeats;
  window.dispatchEvent(new CustomEvent("sentinel"));
  if (previousState === eventListenerBeats) {
    init();
    onMissing();
  }
}
