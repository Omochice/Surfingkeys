import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { conf } from "./conf";
import type { EngineEnv } from "./engineEnv";
import {
  ModeHandle,
  beginBufferingKeyEvents,
  checkEventListener,
  getCurrentMode,
  initModeHub,
  releaseBufferedKeyEvents,
  suppressKeyUp,
} from "./mode";

// A complete EngineEnv whose chrome-facing members are inert stubs; mode.ts only exercises
// isInUIFrame and reportIssue, so tests override just those.
function makeTestEnv(overrides: Partial<EngineEnv> = {}): EngineEnv {
  return {
    notify: () => {},
    isInUIFrame: () => false,
    reportIssue: vi.fn(),
    tabOpenLink: () => {},
    getExtensionURL: (path: string) => path,
    log: () => {},
    surfingkeys: undefined,
    ...overrides,
  };
}

function makeMode(name = "Test"): ModeHandle {
  return new ModeHandle(name);
}

// The mode stack, the window listeners and the settings-ready flag are module-level state that a
// test would otherwise inherit from whichever test happened to run before it.
beforeEach(() => {
  initModeHub(makeTestEnv());
  releaseBufferedKeyEvents();
});

describe("suppressKeyUp", () => {
  it("swallows the next keyup for the keyCode exactly once, however often it was suppressed", () => {
    const mode = makeMode("Normal");
    mode.enter(1);

    suppressKeyUp(90);
    suppressKeyUp(90);

    const first = new Event("keyup");
    Object.defineProperty(first, "keyCode", { value: 90 });
    const firstStop = vi.spyOn(first, "stopImmediatePropagation");
    window.dispatchEvent(first);
    expect(firstStop).toHaveBeenCalled();

    const second = new Event("keyup");
    Object.defineProperty(second, "keyCode", { value: 90 });
    const secondStop = vi.spyOn(second, "stopImmediatePropagation");
    window.dispatchEvent(second);
    expect(secondStop).not.toHaveBeenCalled();

    mode.exit();
  });

  it.each([
    { repeat: false, delivered: 1 },
    { repeat: true, delivered: 0 },
  ])(
    "delivers $delivered keyup after another keydown with repeat $repeat",
    ({ repeat, delivered }) => {
      const mode = makeMode("Normal");
      mode.enter(1);
      const onKeyup = vi.fn();
      document.addEventListener("keyup", onKeyup);
      suppressKeyUp(84);

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "t", keyCode: 84, repeat }));
      document.dispatchEvent(new KeyboardEvent("keyup", { key: "t", keyCode: 84 }));

      document.removeEventListener("keyup", onKeyup);
      mode.exit();
      expect(onKeyup).toHaveBeenCalledTimes(delivered);
    },
  );
});

describe("ModeHandle enter / exit / getCurrentMode", () => {
  // Each test must leave the mode_stack clean.  We do this by explicitly
  // exiting every mode entered during the test.
  it("getCurrent returns the mode at the top of the stack after enter", () => {
    const mode = makeMode("A");
    mode.enter(10);
    expect(getCurrentMode()).toBe(mode);
    mode.exit();
  });

  it("getCurrent returns undefined once the stack is fully cleared", () => {
    // Deterministically drain any modes left on the shared stack by prior tests,
    // then assert the empty-stack contract. exit() removes the current mode and
    // every mode above it, so this loop terminates; the final assertion fails
    // loudly if any mode is still present.
    let guard = 0;
    while (getCurrentMode() !== undefined && guard < 100) {
      getCurrentMode()!.exit();
      guard++;
    }
    expect(getCurrentMode()).toBeUndefined();
  });

  it("exit with peek removes only the targeted mode, leaving modes above it", () => {
    const modeA = makeMode("A");
    const modeB = makeMode("B");

    modeA.enter(5);
    modeB.enter(10);

    expect(getCurrentMode()).toBe(modeB);

    modeA.exit(true);
    expect(getCurrentMode()).toBe(modeB);

    modeB.exit();
  });

  it("exit without peek removes the mode and all modes above it", () => {
    const modeA = makeMode("A");
    const modeB = makeMode("B");

    modeA.enter(5);
    modeB.enter(10);

    modeA.exit();
    expect(getCurrentMode()).not.toBe(modeB);
    expect(getCurrentMode()).not.toBe(modeA);
  });

  it("onEnter callback is called when entering a mode", () => {
    const mode = makeMode("CB");
    const onEnter = vi.fn();
    mode.onEnter = onEnter;

    mode.enter(1);
    expect(onEnter).toHaveBeenCalledOnce();
    mode.exit();
  });

  it("onExit callback receives the position the mode was at", () => {
    const mode = makeMode("CB2");
    let capturedPos: number | undefined;
    mode.onExit = (pos) => {
      capturedPos = pos;
    };

    mode.enter(1);
    mode.exit();
    expect(capturedPos).toBe(0);
  });

  it("runs onExit of the modes above when a lower mode exits", () => {
    const lower = makeMode("Lower");
    const upper = makeMode("Upper");
    upper.onExit = vi.fn();
    lower.enter(1);
    upper.enter(2);

    lower.exit();

    expect(upper.onExit).toHaveBeenCalledOnce();
  });

  it("runs onExit of the modes above on a reentrant enter, but not of the entered mode", () => {
    const lower = makeMode("Lower");
    const upper = makeMode("Upper");
    lower.onExit = vi.fn();
    upper.onExit = vi.fn();
    lower.enter(1);
    upper.enter(2);

    lower.enter(undefined, true);

    expect(upper.onExit).toHaveBeenCalledOnce();
    expect(lower.onExit).not.toHaveBeenCalled();
    lower.exit();
  });

  it("priority controls sort order — higher priority mode becomes getCurrent", () => {
    const lowPri = makeMode("Low");
    const highPri = makeMode("High");

    lowPri.enter(1);
    highPri.enter(100);

    expect(getCurrentMode()).toBe(highPri);

    highPri.exit(true);
    lowPri.exit(true);
  });

  it("reentrant enter pops modes above the re-entered mode", () => {
    const base = makeMode("Base");
    const top = makeMode("Top");

    base.enter(1);
    top.enter(10);

    expect(getCurrentMode()).toBe(top);

    base.enter(undefined, true);
    expect(getCurrentMode()).toBe(base);

    base.exit();
  });
});

describe("ModeHandle.addEventListener", () => {
  it("registers an event listener on the mode and returns this", () => {
    const mode = makeMode("Evt");
    const handler = vi.fn();
    const ret = mode.addEventListener("custom", handler);
    expect(ret).toBe(mode);
    expect(mode.eventListeners["custom"]).toBe(handler);
  });
});

describe("initModeHub", () => {
  it("runs the callback immediately on a normal (non-blank) page", () => {
    const cb = vi.fn();
    initModeHub(makeTestEnv(), cb);
    expect(cb).toHaveBeenCalledOnce();
  });
});

describe("checkEventListener", () => {
  it("does not call onMissing while the hub's sentinel listener is installed", () => {
    const onMissing = vi.fn();
    checkEventListener(onMissing);
    expect(onMissing).not.toHaveBeenCalled();
  });
});

describe("ModeHandle.enter — reentrant=false re-entry reports an issue and leaves the stack intact", () => {
  it("reports an issue and does not pop modes when a non-top mode is re-entered without reentrant", () => {
    const reportIssue = vi.fn();
    initModeHub(makeTestEnv({ reportIssue }));
    const lower = new ModeHandle("Lower");
    const upper = new ModeHandle("Upper");
    lower.enter(1);
    upper.enter(2);
    expect(getCurrentMode()).toBe(upper);

    // Re-enter the lower (non-top, pos > 0) mode without reentrant=true: the else
    // branch must call reportIssue and must NOT slice the stack down to `lower`.
    lower.enter(1, false);

    expect(reportIssue).toHaveBeenCalledTimes(1);
    expect(reportIssue).toHaveBeenCalledWith(
      "Mode Lower pushed into mode stack again.",
      expect.stringContaining("Modes in stack:"),
    );
    expect(getCurrentMode()).toBe(upper);

    upper.exit();
    lower.exit();
  });
});

describe("ModeHandle.addEventListener — registers a new global listened event", () => {
  it("routes a window event of a not-yet-listened type into the mode's handler", () => {
    const mode = makeMode("GlobalEvt");
    const handler = vi.fn();
    // "wheel" is not among the built-in listenedEvents, so addEventListener must
    // install a fresh window listener that funnels through handleStack.
    mode.addEventListener("wheel", handler);
    mode.enter();

    window.dispatchEvent(new Event("wheel"));

    expect(handler).toHaveBeenCalledTimes(1);

    mode.exit();
  });
});

describe("handleStack dispatch — suppression, stopPropagation and Disabled break", () => {
  afterEach(() => {
    // Pop any modes left on the stack between tests.
    for (let i = 0; i < 5; i++) {
      getCurrentMode()?.exit();
    }
  });

  it("skips a higher mode's listener and breaks when a Disabled mode is on top", () => {
    const lower = new ModeHandle("Normal");
    const lowerHandler = vi.fn();
    lower.addEventListener("keydown", lowerHandler);

    const disabled = new ModeHandle("Disabled");
    const disabledHandler = vi.fn((e: Event & { sk_suppressed?: boolean }) => {
      e.sk_suppressed = true;
    });
    disabled.addEventListener("keydown", disabledHandler);

    lower.enter(1);
    disabled.enter(2);

    const event = new Event("keydown") as Event & {
      sk_keyName?: string;
      sk_suppressed?: boolean;
    };
    window.dispatchEvent(event);

    expect(disabledHandler).toHaveBeenCalledTimes(1);
    expect(lowerHandler).not.toHaveBeenCalled();

    disabled.exit();
    lower.exit();
  });
});

describe("key buffering while the page boots", () => {
  afterEach(() => {
    for (let i = 0; i < 5; i++) {
      getCurrentMode()?.exit();
    }
    releaseBufferedKeyEvents();
  });

  it("does not deliver a keydown to mode handlers before the release", () => {
    initModeHub(makeTestEnv());
    beginBufferingKeyEvents();
    const mode = new ModeHandle("Normal");
    const handler = vi.fn();
    mode.addEventListener("keydown", handler);
    mode.enter(1);

    window.dispatchEvent(new Event("keydown"));

    expect(handler).not.toHaveBeenCalled();
  });

  it("delivers buffered keydown to handlers on release", () => {
    initModeHub(makeTestEnv());
    beginBufferingKeyEvents();
    const mode = new ModeHandle("Normal");
    const handler = vi.fn();
    mode.addEventListener("keydown", handler);
    mode.enter(1);

    window.dispatchEvent(new Event("keydown"));
    expect(handler).not.toHaveBeenCalled();

    releaseBufferedKeyEvents();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("keeps buffering when the settings are applied, as the page may still turn out to be disabled", () => {
    initModeHub(makeTestEnv());
    beginBufferingKeyEvents();
    const mode = new ModeHandle("Normal");
    const handler = vi.fn();
    mode.addEventListener("keydown", handler);
    mode.enter(1);

    window.dispatchEvent(new Event("keydown"));

    document.dispatchEvent(new CustomEvent("surfingkeys:userSettingsApplied"));
    expect(handler).not.toHaveBeenCalled();

    releaseBufferedKeyEvents();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("processes buffered keys in the order they were pressed", () => {
    initModeHub(makeTestEnv());
    beginBufferingKeyEvents();
    const mode = new ModeHandle("Normal");
    const seen: Event[] = [];
    mode.addEventListener("keydown", (e) => {
      seen.push(e);
    });
    mode.enter(1);

    const first = new Event("keydown");
    const second = new Event("keydown");
    window.dispatchEvent(first);
    window.dispatchEvent(second);

    releaseBufferedKeyEvents();
    expect(seen).toEqual([first, second]);
  });

  it("delivers keydown immediately after the release", () => {
    initModeHub(makeTestEnv());
    beginBufferingKeyEvents();
    releaseBufferedKeyEvents();
    const mode = new ModeHandle("Normal");
    const handler = vi.fn();
    mode.addEventListener("keydown", handler);
    mode.enter(1);

    window.dispatchEvent(new Event("keydown"));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("buffers keyup until the release, then delivers it", () => {
    initModeHub(makeTestEnv());
    beginBufferingKeyEvents();
    const mode = new ModeHandle("Normal");
    const handler = vi.fn();
    mode.addEventListener("keyup", handler);
    mode.enter(1);

    window.dispatchEvent(new Event("keyup"));
    expect(handler).not.toHaveBeenCalled();

    releaseBufferedKeyEvents();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("clears the keyup-suppression entry when replaying a buffered keyup", () => {
    initModeHub(makeTestEnv());
    beginBufferingKeyEvents();
    const mode = new ModeHandle("Normal");
    // Mirror real handling: a handled keydown marks its matching keyup for suppression.
    mode.addEventListener("keydown", (e) => {
      suppressKeyUp(e.keyCode ?? -1);
    });
    mode.enter(1);

    const keydown = new Event("keydown");
    const keyup = new Event("keyup");
    Object.defineProperty(keydown, "keyCode", { value: 65 });
    Object.defineProperty(keyup, "keyCode", { value: 65 });
    window.dispatchEvent(keydown);
    window.dispatchEvent(keyup);

    releaseBufferedKeyEvents();

    // The buffered keyup must consume the suppression entry on replay; otherwise a
    // later, unrelated live keyup for the same key would be wrongly swallowed.
    const liveKeyup = new Event("keyup");
    Object.defineProperty(liveKeyup, "keyCode", { value: 65 });
    const stopImmediatePropagation = vi.spyOn(liveKeyup, "stopImmediatePropagation");
    window.dispatchEvent(liveKeyup);
    expect(stopImmediatePropagation).not.toHaveBeenCalled();

    mode.exit();
  });

  it("releases the buffer when released directly (e.g. settings fetch failed)", () => {
    initModeHub(makeTestEnv());
    beginBufferingKeyEvents();
    const mode = new ModeHandle("Normal");
    const handler = vi.fn();
    mode.addEventListener("keydown", handler);
    mode.enter(1);

    window.dispatchEvent(new Event("keydown"));
    expect(handler).not.toHaveBeenCalled();

    releaseBufferedKeyEvents();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("releases the buffer after a timeout even if settings never load", () => {
    vi.useFakeTimers();
    try {
      initModeHub(makeTestEnv());
      beginBufferingKeyEvents();
      const mode = new ModeHandle("Normal");
      const handler = vi.fn();
      mode.addEventListener("keydown", handler);
      mode.enter(1);

      window.dispatchEvent(new Event("keydown"));
      expect(handler).not.toHaveBeenCalled();

      vi.advanceTimersByTime(5000);
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("dispatches iframeBoot on the first keydown in an iframe", () => {
    const originalTop = window.top;
    Object.defineProperty(window, "top", { value: {}, configurable: true });
    try {
      initModeHub(makeTestEnv());
      const bootSpy = vi.fn();
      document.addEventListener("surfingkeys:iframeBoot", bootSpy, { once: true });

      window.dispatchEvent(new Event("keydown"));

      expect(bootSpy).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, "top", { value: originalTop, configurable: true });
    }
  });

  it("prevents default and stops propagation for buffered keys", () => {
    initModeHub(makeTestEnv());
    beginBufferingKeyEvents();

    const event = new Event("keydown", { cancelable: true });
    const preventDefault = vi.spyOn(event, "preventDefault");
    const stopImmediatePropagation = vi.spyOn(event, "stopImmediatePropagation");

    window.dispatchEvent(event);

    expect(preventDefault).toHaveBeenCalled();
    expect(stopImmediatePropagation).toHaveBeenCalled();
  });

  it.each(["keydown", "keyup"])("leaves a %s aimed at an input to the page", (eventName) => {
    initModeHub(makeTestEnv());
    beginBufferingKeyEvents();
    const mode = new ModeHandle("Normal");
    const handler = vi.fn();
    mode.addEventListener(eventName, handler);
    mode.enter(1);
    const input = document.createElement("input");
    document.body.append(input);
    const onInput = vi.fn();
    input.addEventListener(eventName, onInput);

    const event = new Event(eventName, { bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    input.remove();
    releaseBufferedKeyEvents();

    expect(event.defaultPrevented).toBe(false);
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(handler).not.toHaveBeenCalled();
  });

  describe("when the focus moves while a key is down", () => {
    let input: HTMLInputElement;
    let replayed: string[];

    beforeEach(() => {
      initModeHub(makeTestEnv());
      beginBufferingKeyEvents();
      replayed = [];
      const mode = new ModeHandle("Normal");
      for (const name of ["keydown", "keyup"]) {
        mode.addEventListener(name, (event) => {
          replayed.push(`${name} ${event.keyCode}`);
        });
      }
      mode.enter(1);
      input = document.createElement("input");
      document.body.append(input);
    });

    afterEach(() => {
      input.remove();
      releaseBufferedKeyEvents();
    });

    /** Dispatch a key event and tell whether it was held back from the page. */
    function press(name: "keydown" | "keyup", keyCode: number, target: HTMLElement): boolean {
      const event = new KeyboardEvent(name, { keyCode, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    }

    it("holds back the keyup of a held-back keydown even if an input has the focus", () => {
      press("keydown", 74, document.body);

      expect(press("keyup", 74, input)).toBe(true);

      releaseBufferedKeyEvents();
      expect(replayed).toEqual(["keydown 74", "keyup 74"]);
    });

    it("holds back the keyup when the held key has repeated into the input", () => {
      press("keydown", 74, document.body);

      expect(press("keydown", 74, input)).toBe(false);
      expect(press("keyup", 74, input)).toBe(true);

      releaseBufferedKeyEvents();
      expect(replayed).toEqual(["keydown 74", "keyup 74"]);
    });

    it("leaves other keys typed into the input to the page", () => {
      press("keydown", 74, document.body);

      expect(press("keydown", 75, input)).toBe(false);
      expect(press("keyup", 75, input)).toBe(false);
    });

    it("leaves the key to the page again once its held-back press has ended", () => {
      press("keydown", 74, document.body);
      press("keyup", 74, input);

      expect(press("keydown", 74, input)).toBe(false);
      expect(press("keyup", 74, input)).toBe(false);
    });

    it("leaves the keyup of a key typed into an input to the page after the input loses focus", () => {
      press("keydown", 74, input);

      expect(press("keyup", 74, document.body)).toBe(false);

      releaseBufferedKeyEvents();
      expect(replayed).toEqual([]);
    });
  });

  it("buffers a keydown aimed at an editable body while editableBodyCare is on", () => {
    const savedCare = conf.editableBodyCare;
    conf.editableBodyCare = true;
    Object.defineProperty(document.body, "isContentEditable", { value: true, configurable: true });
    initModeHub(makeTestEnv());
    beginBufferingKeyEvents();

    const event = new Event("keydown", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    Reflect.deleteProperty(document.body, "isContentEditable");
    conf.editableBodyCare = savedCare;

    expect(event.defaultPrevented).toBe(true);
  });

  it("buffers multiple iframe keys pressed before boot and delivers them in order", () => {
    const originalTop = window.top;
    Object.defineProperty(window, "top", { value: {}, configurable: true });
    try {
      initModeHub(makeTestEnv());
      beginBufferingKeyEvents();
      const mode = new ModeHandle("Normal");
      const seen: Event[] = [];
      mode.addEventListener("keydown", (e) => {
        seen.push(e);
      });

      // Keys arrive while the iframe is still booting (modeStack empty).
      const first = new Event("keydown");
      const second = new Event("keydown");
      window.dispatchEvent(first);
      window.dispatchEvent(second);
      expect(seen).toHaveLength(0);

      mode.enter(1);
      releaseBufferedKeyEvents();

      expect(seen).toEqual([first, second]);
    } finally {
      Object.defineProperty(window, "top", { value: originalTop, configurable: true });
    }
  });

  it("buffers and prevents default on the boot key when the boot handler starts buffering", () => {
    const originalTop = window.top;
    Object.defineProperty(window, "top", { value: {}, configurable: true });
    try {
      // Mirror the content script: start buffering synchronously when the iframe boots.
      document.addEventListener(
        "surfingkeys:iframeBoot",
        () => {
          beginBufferingKeyEvents();
        },
        { once: true },
      );
      initModeHub(makeTestEnv());
      const mode = new ModeHandle("Normal");
      const handler = vi.fn();
      mode.addEventListener("keydown", handler);

      const event = new Event("keydown", { cancelable: true });
      const preventDefault = vi.spyOn(event, "preventDefault");
      window.dispatchEvent(event);
      expect(handler).not.toHaveBeenCalled();
      expect(preventDefault).toHaveBeenCalled();

      mode.enter(1);
      releaseBufferedKeyEvents();
      expect(handler).toHaveBeenCalledTimes(1);

      mode.exit();
    } finally {
      Object.defineProperty(window, "top", { value: originalTop, configurable: true });
    }
  });

  it("replays a buffered iframe boot key when released directly (settings fetch failed)", () => {
    const originalTop = window.top;
    Object.defineProperty(window, "top", { value: {}, configurable: true });
    try {
      document.addEventListener(
        "surfingkeys:iframeBoot",
        () => {
          beginBufferingKeyEvents();
        },
        { once: true },
      );
      initModeHub(makeTestEnv());
      const mode = new ModeHandle("Normal");
      const handler = vi.fn();
      mode.addEventListener("keydown", handler);

      window.dispatchEvent(new Event("keydown"));
      expect(handler).not.toHaveBeenCalled();

      mode.enter(1);
      releaseBufferedKeyEvents();
      expect(handler).toHaveBeenCalledTimes(1);

      mode.exit();
    } finally {
      Object.defineProperty(window, "top", { value: originalTop, configurable: true });
    }
  });

  it("replays an arbitrary keydown/keyup sequence to handlers in dispatch order", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom("keydown", "keyup"), { maxLength: 30 }), (names) => {
        initModeHub(makeTestEnv());
        beginBufferingKeyEvents();
        const mode = new ModeHandle("Normal");
        const seen: string[] = [];
        mode.addEventListener("keydown", () => {
          seen.push("keydown");
        });
        mode.addEventListener("keyup", () => {
          seen.push("keyup");
        });
        mode.enter(1);

        for (const name of names) {
          window.dispatchEvent(new Event(name));
        }
        expect(seen).toHaveLength(0);

        releaseBufferedKeyEvents();
        expect(seen).toStrictEqual(names);

        mode.exit();
      }),
    );
  });
});
