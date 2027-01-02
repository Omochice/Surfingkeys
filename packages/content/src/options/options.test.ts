import { flush } from "@sk/test-support/helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import optionsMain from "./options";

// Every id here mirrors options.html, which is what the module queries at init time.
function buildDOM(): void {
  document.body.innerHTML = `
    <div id="keyPicker" style="display:none">
      <div class="pressedKey"><kbd id="inputKey">&nbsp;</kbd></div>
    </div>
    <input id="advancedToggler" type="checkbox" />
    <span id="advancedTip"></span>
    <div id="basicSettings"></div>
    <div id="basicMappings"></div>
    <div id="advancedSetting" style="display:none"></div>
    <div id="searchAliases"></div>
    <div id="localPathForSettings" style="display:none"></div>
    <input id="localPath" type="text" value="" />
    <span class="infoPointer" for="infoTarget">?</span>
    <div id="infoTarget" style="display:none"></div>
    <script type="text/plain" id="sample">sample snippet</script>
    <input id="save_button" type="button" value="Save" />
    <div id="mappings_container">
      <textarea id="mappings" style="width:100%;height:400px;font-family:monospace;font-size:13px"></textarea>
    </div>
    <h3 id="resetSettings">Reset</h3>
  `;
}

function makeNotify() {
  return vi.fn((_action: string, _args?: Record<string, unknown>) => {});
}

function makeRequest() {
  return vi.fn((_action: string, _args?: Record<string, unknown>) => new Promise<any>(() => {}));
}

function makeKeyboardUtils() {
  return {
    encodeKeystroke: (k: string) => k,
    decodeKeystroke: (k: string) => k,
  };
}

function makeMode() {
  return class FakeMode {
    name: string;
    container?: unknown;
    eventListeners: Record<string, (...args: any[]) => void> = {};

    constructor(name: string) {
      this.name = name;
    }

    addEventListener(evt: string, fn: (...args: any[]) => void) {
      this.eventListeners[evt] = fn;
      return this;
    }

    enter(..._args: unknown[]) {}
    exit(..._args: unknown[]) {}
  };
}

function makeCreateElementWithContent() {
  return (tag: string, content = "", attrs: Record<string, string> = {}): HTMLElement => {
    const el = document.createElement(tag);
    el.innerHTML = content;
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, v);
    }
    return el;
  };
}

function initOptions(runtimeSpy = makeNotify(), requestSpy = makeRequest()) {
  optionsMain({
    notify: runtimeSpy,
    request: requestSpy,
    KeyboardUtils: makeKeyboardUtils(),
    ModeHandle: makeMode() as any,
    createElementWithContent: makeCreateElementWithContent(),
    getBrowserName: () => "Chrome",
    htmlEncode: (s: string) => s,
    reportIssue: (_title: string, _desc: string) => {},
    setSanitizedContent: (elm: Element, str: string) => {
      elm.innerHTML = str;
    },
    showBanner: (_msg: string, _timeout?: number) => {},
  });
  return runtimeSpy;
}

function fireUserSettingsLoaded(settings: Record<string, unknown> = {}) {
  document.dispatchEvent(
    new CustomEvent("surfingkeys:userSettingsLoaded", {
      detail: {
        settings,
        disabledSearchAliases: {},
        // Leave the callback uninvoked: returning empty aliases would make renderSearchAlias
        // reschedule its getSearchAliases retry forever, leaking a 300ms timer into the suite.
        frontCommand: (_req: unknown, _cb: (r: any) => void) => {},
      },
    }),
  );
}

describe("options page initialization", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("requests updateSettings with showAdvanced when the advanced toggler is clicked", () => {
    const request = makeRequest();
    initOptions(makeNotify(), request);
    const toggler = document.getElementById("advancedToggler") as HTMLInputElement;
    toggler.checked = true;
    toggler.onclick!(new MouseEvent("click") as unknown as PointerEvent);

    expect(request).toHaveBeenCalledWith("updateSettings", { settings: { showAdvanced: true } });
  });

  it("requests updateSettings with showAdvanced=false when toggler is unchecked before click", () => {
    const request = makeRequest();
    initOptions(makeNotify(), request);
    const toggler = document.getElementById("advancedToggler") as HTMLInputElement;
    toggler.checked = false;
    toggler.onclick!(new MouseEvent("click") as unknown as PointerEvent);

    expect(request).toHaveBeenCalledWith("updateSettings", { settings: { showAdvanced: false } });
  });
});

describe("showAdvanced toggle behavior", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("showBanner is called with the error from the updateSettings response", async () => {
    const showBanner = vi.fn();
    const request = vi.fn(() => Promise.resolve({ error: "something went wrong" }));

    optionsMain({
      notify: makeNotify() as any,
      request: request as any,
      KeyboardUtils: makeKeyboardUtils(),
      ModeHandle: makeMode() as any,
      createElementWithContent: makeCreateElementWithContent(),
      getBrowserName: () => "Chrome",
      htmlEncode: (s: string) => s,
      reportIssue: (_title: string, _desc: string) => {},
      setSanitizedContent: (elm: Element, str: string) => {
        elm.innerHTML = str;
      },
      showBanner,
    });

    const toggler = document.getElementById("advancedToggler") as HTMLInputElement;
    toggler.checked = true;
    toggler.onclick!(new MouseEvent("click") as unknown as PointerEvent);
    await flush();

    expect(showBanner).toHaveBeenCalledWith("something went wrong", 3000);
  });
});

describe("resetSettings button", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("changes reset button text to a warning on first click", () => {
    initOptions();
    const btn = document.getElementById("resetSettings") as HTMLElement;
    btn.innerText = "Reset";
    btn.onclick!(new MouseEvent("click") as unknown as PointerEvent);
    expect(btn.innerText).toContain("WARNING");
  });

  it("requests resetSettings on the second click", () => {
    const request = makeRequest();
    initOptions(makeNotify(), request);
    const btn = document.getElementById("resetSettings") as HTMLElement;
    btn.innerText = "Reset";
    btn.onclick!(new MouseEvent("click") as unknown as PointerEvent);
    expect(request).not.toHaveBeenCalledWith("resetSettings");

    btn.onclick!(new MouseEvent("click") as unknown as PointerEvent);
    expect(request).toHaveBeenCalledWith("resetSettings");
  });
});

describe("infoPointer toggle", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("toggles the target element from display:none to visible on click", () => {
    initOptions();
    const pointer = document.querySelector(".infoPointer") as HTMLElement;
    const target = document.getElementById("infoTarget") as HTMLElement;
    target.style.display = "none";

    pointer.onclick!(new MouseEvent("click") as unknown as PointerEvent);

    expect(target.style.display).toBe("");
  });

  it("toggles the target element back to display:none when visible", () => {
    initOptions();
    const pointer = document.querySelector(".infoPointer") as HTMLElement;
    const target = document.getElementById("infoTarget") as HTMLElement;
    target.style.display = "";

    pointer.onclick!(new MouseEvent("click") as unknown as PointerEvent);

    expect(target.style.display).toBe("none");
  });
});

describe("renderSettings", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("populates localPath input when settings contain a localPath", () => {
    initOptions();
    fireUserSettingsLoaded({ localPath: "/home/user/.surfingkeys.js" });

    const localPathInput = document.getElementById("localPath") as HTMLInputElement;
    expect(localPathInput.value).toBe("/home/user/.surfingkeys.js");
  });

  it("shows advanced setting div when showAdvanced is true (non-MV3)", () => {
    initOptions();
    fireUserSettingsLoaded({ showAdvanced: true });

    const advancedDiv = document.getElementById("advancedSetting") as HTMLElement;
    expect(advancedDiv.style.display).toBe("");
  });

  it("hides advanced setting div and shows basic settings when showAdvanced is false", () => {
    initOptions();
    fireUserSettingsLoaded({ showAdvanced: false });

    const basicDiv = document.getElementById("basicSettings") as HTMLElement;
    const advancedDiv = document.getElementById("advancedSetting") as HTMLElement;
    expect(basicDiv.style.display).toBe("");
    expect(advancedDiv.style.display).toBe("none");
  });
});

describe("saveSettings via save_button", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("calls notify updateSettings with snippets when saving without a local path", () => {
    const notify = initOptions();
    // Settings must be loaded first so mappingsEditor is created.
    fireUserSettingsLoaded({});

    const textarea = document.getElementById("mappings") as HTMLTextAreaElement;
    textarea.value = "api.mapkey('x', 'test', function(){});";

    const saveBtn = document.getElementById("save_button") as HTMLInputElement;
    saveBtn.onclick!(new MouseEvent("click") as unknown as PointerEvent);

    expect(notify).toHaveBeenCalledWith("updateSettings", {
      settings: {
        snippets: "api.mapkey('x', 'test', function(){});",
        localPath: "",
      },
    });
  });

  it("requests loadSettingsFromUrl when a new localPath is set", () => {
    const request = makeRequest();
    initOptions(makeNotify(), request);
    fireUserSettingsLoaded({});

    const localPathInput = document.getElementById("localPath") as HTMLInputElement;
    localPathInput.value = "https://example.com/settings.js";

    const saveBtn = document.getElementById("save_button") as HTMLInputElement;
    saveBtn.onclick!(new MouseEvent("click") as unknown as PointerEvent);

    expect(request).toHaveBeenCalledWith("loadSettingsFromUrl", {
      url: "https://example.com/settings.js",
    });
  });
});

describe("getURIPath (via saveSettings)", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("prefixes a bare file path with file:///", () => {
    const request = makeRequest();
    initOptions(makeNotify(), request);
    fireUserSettingsLoaded({});

    const localPathInput = document.getElementById("localPath") as HTMLInputElement;
    localPathInput.value = "/home/user/settings.js";

    const saveBtn = document.getElementById("save_button") as HTMLInputElement;
    saveBtn.onclick!(new MouseEvent("click") as unknown as PointerEvent);

    expect(request).toHaveBeenCalledWith("loadSettingsFromUrl", {
      url: "file:///home/user/settings.js",
    });
  });

  it("leaves an http URL unchanged", () => {
    const request = makeRequest();
    initOptions(makeNotify(), request);
    fireUserSettingsLoaded({});

    const localPathInput = document.getElementById("localPath") as HTMLInputElement;
    localPathInput.value = "http://example.com/settings.js";

    const saveBtn = document.getElementById("save_button") as HTMLInputElement;
    saveBtn.onclick!(new MouseEvent("click") as unknown as PointerEvent);

    expect(request).toHaveBeenCalledWith("loadSettingsFromUrl", {
      url: "http://example.com/settings.js",
    });
  });

  it("converts a Windows-style backslash path to file:/// with forward slashes", () => {
    const request = makeRequest();
    initOptions(makeNotify(), request);
    fireUserSettingsLoaded({});

    const localPathInput = document.getElementById("localPath") as HTMLInputElement;
    localPathInput.value = String.raw`C:\Users\user\settings.js`;

    const saveBtn = document.getElementById("save_button") as HTMLInputElement;
    saveBtn.onclick!(new MouseEvent("click") as unknown as PointerEvent);

    expect(request).toHaveBeenCalledWith("loadSettingsFromUrl", {
      url: "file:///C:/Users/user/settings.js",
    });
  });
});

describe("Firefox-specific localPathForSettings display", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("shows #localPathForSettings when the browser is Firefox", () => {
    const localPathDiv = document.getElementById("localPathForSettings") as HTMLElement;
    localPathDiv.style.display = "none";

    optionsMain({
      notify: makeNotify() as any,
      request: makeRequest() as any,
      KeyboardUtils: makeKeyboardUtils(),
      ModeHandle: makeMode() as any,
      createElementWithContent: makeCreateElementWithContent(),
      getBrowserName: () => "Firefox",
      htmlEncode: (s: string) => s,
      reportIssue: (_title: string, _desc: string) => {},
      setSanitizedContent: (elm: Element, str: string) => {
        elm.innerHTML = str;
      },
      showBanner: (_msg: string, _timeout?: number) => {},
    });

    expect(localPathDiv.style.display).toBe("");
  });

  it("does not show #localPathForSettings when the browser is Chrome", () => {
    const localPathDiv = document.getElementById("localPathForSettings") as HTMLElement;
    localPathDiv.style.display = "none";

    initOptions(); // uses Chrome

    expect(localPathDiv.style.display).toBe("none");
  });
});

describe("MV3 advanced toggler", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("disables the toggler when isMV3 is true and user scripts are not available", () => {
    initOptions();
    fireUserSettingsLoaded({ isMV3: true, isUserScriptsAvailable: false });

    const toggler = document.getElementById("advancedToggler") as HTMLInputElement;
    expect(toggler.disabled).toBe(true);
  });

  it("keeps toggler enabled when isMV3 is false", () => {
    initOptions();
    fireUserSettingsLoaded({ isMV3: false, showAdvanced: true });

    const toggler = document.getElementById("advancedToggler") as HTMLInputElement;
    expect(toggler.disabled).toBe(false);
  });

  it("updates the advancedTip text for MV3", () => {
    initOptions();
    fireUserSettingsLoaded({ isMV3: true, isUserScriptsAvailable: false });

    const tip = document.getElementById("advancedTip") as HTMLElement;
    expect(tip.innerText).toContain("Developer mode");
  });
});

describe("advancedToggler checked state", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("ticks the toggler when showAdvanced is true", () => {
    initOptions();
    fireUserSettingsLoaded({ showAdvanced: true });

    const toggler = document.getElementById("advancedToggler") as HTMLInputElement;
    expect(toggler.checked).toBe(true);
  });

  it("unticks the toggler when showAdvanced is false", () => {
    initOptions();
    fireUserSettingsLoaded({ showAdvanced: true });
    fireUserSettingsLoaded({ showAdvanced: false });

    const toggler = document.getElementById("advancedToggler") as HTMLInputElement;
    expect(toggler.checked).toBe(false);
  });

  it("unticks the toggler the user ticked once the settings are reset", async () => {
    const request = vi.fn((action: string) =>
      Promise.resolve(action === "resetSettings" ? { settings: { showAdvanced: false } } : {}),
    );
    initOptions(makeNotify(), request as any);
    fireUserSettingsLoaded({ showAdvanced: false });
    const toggler = document.getElementById("advancedToggler") as HTMLInputElement;
    toggler.click();
    await flush();

    const btn = document.getElementById("resetSettings") as HTMLElement;
    btn.innerText = "Reset";
    btn.click();
    btn.click();
    await flush();

    expect(toggler.checked).toBe(false);
  });

  it.each([true, false])(
    "returns the toggler to its state when switching to %s is refused",
    async (showAdvanced) => {
      initOptions(makeNotify(), vi.fn(() => Promise.resolve({ error: "refused" })) as any);
      fireUserSettingsLoaded({ showAdvanced: !showAdvanced });
      const toggler = document.getElementById("advancedToggler") as HTMLInputElement;

      toggler.click();
      await flush();

      expect(toggler.checked).toBe(!showAdvanced);
    },
  );
});

describe("renderSearchAlias retry timer", () => {
  beforeEach(() => {
    buildDOM();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("does not schedule a getSearchAliases retry when no search aliases are returned", () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    initOptions();
    fireUserSettingsLoaded({});

    // An empty aliases response must not leave a recurring retry timer behind; 300ms is unique to
    // renderSearchAlias's getSearchAliases retry, so its presence flags the leaked timer.
    const retryScheduled = setTimeoutSpy.mock.calls.some((call) => call[1] === 300);
    expect(retryScheduled).toBe(false);
  });
});

describe("surfingkeys:defaultSettingsLoaded event", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("filters basicMappings to only those found in normal.mappings", () => {
    initOptions();

    const mockMapping = {
      meta: { annotation: "scroll down" },
    };
    const normalMock = {
      mappings: {
        find: (key: string) => (key === "j" ? mockMapping : null),
      },
    };

    document.dispatchEvent(
      new CustomEvent("surfingkeys:defaultSettingsLoaded", {
        detail: { normal: normalMock },
      }),
    );

    fireUserSettingsLoaded({});

    const mappingsDiv = document.getElementById("basicMappings") as HTMLElement;
    expect(mappingsDiv.innerHTML).toContain("scroll down");
  });

  it.each([
    { annotation: "Scroll down", description: "Scroll down" },
    { annotation: ["Close current tab"], description: "Close current tab" },
    {
      annotation: ["Search selected with {0}", "Google"],
      description: "Search selected with Google",
    },
    { annotation: undefined, description: "" },
  ])("describes a key annotated with $annotation", ({ annotation, description }) => {
    initOptions();

    document.dispatchEvent(
      new CustomEvent("surfingkeys:defaultSettingsLoaded", {
        detail: {
          normal: {
            mappings: { find: (key: string) => (key === "x" ? { meta: { annotation } } : null) },
          },
        },
      }),
    );
    fireUserSettingsLoaded({});

    expect(document.querySelector("#basicMappings .annotation")?.textContent).toBe(description);
  });
});

// A Mode factory that records every created instance so tests can retrieve
// named instances (e.g. "KeyPicker") without reaching into module internals.
function makeTrackingMode() {
  const instances: Map<string, any> = new Map();

  const ModeClass = class TrackingFakeMode {
    name: string;
    container?: unknown;
    eventListeners: Record<string, (...args: any[]) => void> = {};

    constructor(name: string) {
      this.name = name;
      instances.set(name, this);
    }

    addEventListener(evt: string, fn: (...args: any[]) => void) {
      this.eventListeners[evt] = fn;
      return this;
    }

    enter(..._args: unknown[]) {}

    exit(..._args: unknown[]) {}
  };

  return { ModeClass, instances };
}

function fireUserSettingsLoadedWith(
  settings: Record<string, unknown>,
  frontCommand: (req: unknown, cb: (r: any) => void) => void,
) {
  document.dispatchEvent(
    new CustomEvent("surfingkeys:userSettingsLoaded", {
      detail: {
        settings,
        disabledSearchAliases: {},
        frontCommand,
      },
    }),
  );
}

describe("KeyPicker keydown: Escape hides the picker", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("hides the keyPicker div when Escape is pressed", () => {
    const { ModeClass, instances } = makeTrackingMode();

    optionsMain({
      notify: makeNotify() as any,
      request: makeRequest() as any,
      KeyboardUtils: makeKeyboardUtils(),
      ModeHandle: ModeClass as any,
      createElementWithContent: makeCreateElementWithContent(),
      getBrowserName: () => "Chrome",
      htmlEncode: (s: string) => s,
      reportIssue: (_title: string, _desc: string) => {},
      setSanitizedContent: (elm: Element, str: string) => {
        elm.innerHTML = str;
      },
      showBanner: (_msg: string, _timeout?: number) => {},
    });

    const kp = instances.get("KeyPicker");
    expect(kp).toBeDefined();

    const keyPickerDiv = document.getElementById("keyPicker") as HTMLElement;
    keyPickerDiv.style.display = "";

    const event: Record<string, unknown> = { keyCode: 27, sk_keyName: "<Esc>" };
    kp.eventListeners["keydown"]?.(event);

    expect(keyPickerDiv.style.display).toBe("none");
    expect(event["sk_stopPropagation"]).toBe(true);
  });
});

describe("KeyPicker keydown: regular character appends to key", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("appends a character to the key display when a regular key is pressed", () => {
    const { ModeClass, instances } = makeTrackingMode();

    optionsMain({
      notify: makeNotify() as any,
      request: makeRequest() as any,
      KeyboardUtils: makeKeyboardUtils(),
      ModeHandle: ModeClass as any,
      createElementWithContent: makeCreateElementWithContent(),
      getBrowserName: () => "Chrome",
      htmlEncode: (s: string) => s,
      reportIssue: (_title: string, _desc: string) => {},
      setSanitizedContent: (elm: Element, str: string) => {
        elm.innerHTML = str;
      },
      showBanner: (_msg: string, _timeout?: number) => {},
    });

    const kp = instances.get("KeyPicker");
    // A single-character sk_keyName is what selects the char-append branch.
    const event: Record<string, unknown> = { keyCode: 65, sk_keyName: "a" };
    kp.eventListeners["keydown"]?.(event);

    const inputKey = document.getElementById("inputKey") as HTMLElement;
    expect(inputKey.innerHTML).toBe("a");
    expect(event["sk_stopPropagation"]).toBe(true);
  });
});

// Render the basic-mapping kbd for `origin` through the real options flow, so its onclick is wired
// to KeyPicker.enter exactly as production does. Driving enter by clicking the returned element
// exercises the controller's public surface without reaching into module internals.
function renderBasicMappingKbd(origin: string, userSettings: Record<string, unknown> = {}) {
  const notify = makeNotify();
  const { ModeClass, instances } = makeTrackingMode();

  optionsMain({
    notify: notify as any,
    request: makeRequest() as any,
    KeyboardUtils: makeKeyboardUtils(),
    ModeHandle: ModeClass as any,
    createElementWithContent: makeCreateElementWithContent(),
    getBrowserName: () => "Chrome",
    htmlEncode: (s: string) => s,
    reportIssue: (_title: string, _desc: string) => {},
    setSanitizedContent: (elm: Element, str: string) => {
      elm.innerHTML = str;
    },
    showBanner: (_msg: string, _timeout?: number) => {},
  });

  document.dispatchEvent(
    new CustomEvent("surfingkeys:defaultSettingsLoaded", {
      detail: {
        normal: {
          mappings: { find: () => ({ meta: { annotation: "" } }) },
        },
      },
    }),
  );
  fireUserSettingsLoaded(userSettings);

  const basicMappingsDiv = document.getElementById("basicMappings") as HTMLElement;
  const kbd = basicMappingsDiv.querySelector(`kbd[data-origin="${origin}"]`) as HTMLElement;
  return { notify, instances, kbd };
}

describe("KeyPicker enter: show keyPicker and populate from kbd element", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("shows the keyPicker div and sets the displayed key from the clicked kbd", () => {
    const { kbd } = renderBasicMappingKbd("j");
    const keyPickerDiv = document.getElementById("keyPicker") as HTMLElement;
    keyPickerDiv.style.display = "none";
    // The rendered kbd shows its key; jsdom needs innerText set for enter()'s getter to read it.
    kbd.innerText = "j";

    kbd.click();

    expect(keyPickerDiv.style.display).toBe("");
    const inputKey = document.getElementById("inputKey") as HTMLElement;
    expect(inputKey.innerHTML).toBe("j");
  });

  it("clears the key when the kbd innerText is the disabled-placeholder '🚫'", () => {
    const { kbd } = renderBasicMappingKbd("j", { basicMappings: { j: "" } });
    kbd.innerText = "🚫";

    kbd.click();

    // An empty key is what showKey renders as "&nbsp;".
    const inputKey = document.getElementById("inputKey") as HTMLElement;
    expect(inputKey.innerHTML).toBe("&nbsp;");
  });
});

describe("KeyPicker keydown: Enter saves the mapping", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("calls notify updateSettings with basicMappings when Enter is pressed after picking a key", () => {
    const { notify, instances, kbd } = renderBasicMappingKbd("j");
    kbd.innerText = "j";

    kbd.click();

    const kp = instances.get("KeyPicker");
    // Press 'k' to change the binding away from its origin, then Enter to persist it.
    kp.eventListeners["keydown"]?.({ keyCode: 65, sk_keyName: "k" });
    kp.eventListeners["keydown"]?.({ keyCode: 13, sk_keyName: "<Enter>" });

    expect(notify).toHaveBeenCalledWith(
      "updateSettings",
      expect.objectContaining({
        settings: expect.objectContaining({ basicMappings: expect.any(Object) }),
      }),
    );
  });

  it("keeps a key mapped to a double quote when another key is changed", () => {
    const { notify, instances, kbd } = renderBasicMappingKbd("j", { basicMappings: { d: '"' } });
    kbd.innerText = "";

    kbd.click();

    const kp = instances.get("KeyPicker");
    kp.eventListeners["keydown"]?.({ keyCode: 75, sk_keyName: "k" });
    kp.eventListeners["keydown"]?.({ keyCode: 13, sk_keyName: "<Enter>" });

    expect(notify).toHaveBeenCalledWith("updateSettings", {
      settings: { basicMappings: { d: '"', j: "k" } },
    });
  });
});

describe("KeyPicker keydown: Backspace removes last character", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("removes the last character of the accumulated key on Backspace", () => {
    const { ModeClass, instances } = makeTrackingMode();

    optionsMain({
      notify: makeNotify() as any,
      request: makeRequest() as any,
      KeyboardUtils: makeKeyboardUtils(),
      ModeHandle: ModeClass as any,
      createElementWithContent: makeCreateElementWithContent(),
      getBrowserName: () => "Chrome",
      htmlEncode: (s: string) => s,
      reportIssue: (_title: string, _desc: string) => {},
      setSanitizedContent: (elm: Element, str: string) => {
        elm.innerHTML = str;
      },
      showBanner: (_msg: string, _timeout?: number) => {},
    });

    const kp = instances.get("KeyPicker");

    kp.eventListeners["keydown"]?.({ keyCode: 65, sk_keyName: "a" });
    kp.eventListeners["keydown"]?.({ keyCode: 66, sk_keyName: "b" });

    let inputKey = document.getElementById("inputKey") as HTMLElement;
    expect(inputKey.innerHTML).toBe("ab");

    kp.eventListeners["keydown"]?.({ keyCode: 8, sk_keyName: "<BS>" });

    inputKey = document.getElementById("inputKey") as HTMLElement;
    expect(inputKey.innerHTML).toBe("a");
  });
});

describe("renderSettings with snippets", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("populates the mappings textarea with snippets from settings", () => {
    initOptions();
    fireUserSettingsLoaded({ snippets: "// my custom settings" });

    const textarea = document.getElementById("mappings") as HTMLTextAreaElement;
    expect(textarea.value).toBe("// my custom settings");
  });

  it("falls back to the sample snippet when settings.snippets is empty", () => {
    initOptions();
    fireUserSettingsLoaded({ snippets: "" });

    const textarea = document.getElementById("mappings") as HTMLTextAreaElement;
    expect(textarea.value).toBe("sample snippet");
  });
});

describe("renderSearchAlias: aliases with object prompt", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("uses alias.prompt.html when prompt is an object with an html property", async () => {
    initOptions();

    fireUserSettingsLoadedWith({}, (_req: unknown, cb: (r: any) => void) => {
      cb({
        aliases: {
          g: { prompt: { html: "<img src='google.png'/>" } },
        },
      });
    });

    // renderSearchAlias appends only once its own promise resolves.
    await new Promise((r) => setTimeout(r, 0));

    // jsdom normalizes the markup (single quotes become double, the self-closing slash is
    // dropped), so the parsed DOM is the stable thing to assert on.
    const searchAliases = document.getElementById("searchAliases") as HTMLElement;
    const img = searchAliases.querySelector("img");
    expect(img).not.toBeNull();
    expect(img!.getAttribute("src")).toBe("google.png");
  });

  it("uses alias.prompt string directly when prompt is a plain string", async () => {
    initOptions();

    fireUserSettingsLoadedWith({}, (_req: unknown, cb: (r: any) => void) => {
      cb({
        aliases: {
          b: { prompt: "Bing" },
        },
      });
    });

    await new Promise((r) => setTimeout(r, 0));

    const searchAliases = document.getElementById("searchAliases") as HTMLElement;
    expect(searchAliases.innerHTML).toContain("Bing");
  });

  it("toggling a search alias checkbox calls notify to update disabledSearchAliases", async () => {
    // Earlier tests leave their own optionsMain listeners on the document, so every
    // userSettingsLoaded event reaches all of them and several instances append checkboxes.
    // Clearing the container and taking the last checkbox isolates this instance's own row.
    const notify = makeNotify();

    optionsMain({
      notify: notify as any,
      request: makeRequest() as any,
      KeyboardUtils: makeKeyboardUtils(),
      ModeHandle: makeMode() as any,
      createElementWithContent: makeCreateElementWithContent(),
      getBrowserName: () => "Chrome",
      htmlEncode: (s: string) => s,
      reportIssue: (_title: string, _desc: string) => {},
      setSanitizedContent: (elm: Element, str: string) => {
        elm.innerHTML = str;
      },
      showBanner: (_msg: string, _timeout?: number) => {},
    });

    document.getElementById("searchAliases")!.innerHTML = "";

    fireUserSettingsLoadedWith({}, (_req: unknown, cb: (r: any) => void) => {
      cb({
        aliases: {
          g: { prompt: "Google" },
        },
      });
    });

    await new Promise((r) => setTimeout(r, 0));

    const checkboxes = Array.from(
      document.querySelectorAll("#searchAliases input"),
    ) as HTMLInputElement[];
    expect(checkboxes.length).toBeGreaterThan(0);
    const lastCheckbox = checkboxes.at(-1)!;
    lastCheckbox.onchange!(new Event("change") as unknown as Event);

    expect(notify).toHaveBeenCalledWith(
      "updateSettings",
      expect.objectContaining({
        settings: expect.objectContaining({ disabledSearchAliases: expect.any(Object) }),
      }),
    );
  });
});

describe("saveSettings: loadSettingsFromUrl callback updates snippets", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("updates the textarea with snippets returned from loadSettingsFromUrl", async () => {
    const request = vi.fn((action: string) =>
      action === "loadSettingsFromUrl"
        ? Promise.resolve({
            status: "200 OK",
            snippets: "// remote settings",
            renderKeyMappings: () => {},
          })
        : new Promise<any>(() => {}),
    );

    optionsMain({
      notify: makeNotify() as any,
      request: request as any,
      KeyboardUtils: makeKeyboardUtils(),
      ModeHandle: makeMode() as any,
      createElementWithContent: makeCreateElementWithContent(),
      getBrowserName: () => "Chrome",
      htmlEncode: (s: string) => s,
      reportIssue: (_title: string, _desc: string) => {},
      setSanitizedContent: (elm: Element, str: string) => {
        elm.innerHTML = str;
      },
      showBanner: (_msg: string, _timeout?: number) => {},
    });

    fireUserSettingsLoaded({});

    const localPathInput = document.getElementById("localPath") as HTMLInputElement;
    localPathInput.value = "https://example.com/remote-settings.js";

    const saveBtn = document.getElementById("save_button") as HTMLInputElement;
    saveBtn.onclick!(new MouseEvent("click") as unknown as PointerEvent);
    await flush();

    const textarea = document.getElementById("mappings") as HTMLTextAreaElement;
    expect(textarea.value).toBe("// remote settings");
  });

  it("falls back to the sample snippet when the remote response has no snippets and the editor is empty", async () => {
    // Omitting snippets, together with the emptied editor below, is what selects
    // the arm that restores the sample snippet.
    const request = vi.fn((action: string) =>
      action === "loadSettingsFromUrl"
        ? Promise.resolve({ status: "200 OK", renderKeyMappings: () => {} })
        : new Promise<any>(() => {}),
    );

    optionsMain({
      notify: makeNotify() as any,
      request: request as any,
      KeyboardUtils: makeKeyboardUtils(),
      ModeHandle: makeMode() as any,
      createElementWithContent: makeCreateElementWithContent(),
      getBrowserName: () => "Chrome",
      htmlEncode: (s: string) => s,
      reportIssue: (_title: string, _desc: string) => {},
      setSanitizedContent: (elm: Element, str: string) => {
        elm.innerHTML = str;
      },
      showBanner: (_msg: string, _timeout?: number) => {},
    });

    fireUserSettingsLoaded({});
    const textarea = document.getElementById("mappings") as HTMLTextAreaElement;
    textarea.value = "";

    const localPathInput = document.getElementById("localPath") as HTMLInputElement;
    localPathInput.value = "https://example.com/empty-settings.js";

    const saveBtn = document.getElementById("save_button") as HTMLInputElement;
    saveBtn.onclick!(new MouseEvent("click") as unknown as PointerEvent);
    await flush();

    expect(textarea.value).toBe("sample snippet");
  });
});

describe("advancedToggler onclick — success arm shows/hides the advanced panels", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("reveals the advanced panel and marks the toggler checked when the update succeeds", async () => {
    // An error-free response is what selects the success arm.
    const request = vi.fn(() => Promise.resolve({}));
    initOptions(makeNotify(), request as any);

    const toggler = document.getElementById("advancedToggler") as HTMLInputElement;
    toggler.checked = true;
    toggler.onclick!(new MouseEvent("click") as unknown as PointerEvent);
    await flush();

    const advancedDiv = document.getElementById("advancedSetting") as HTMLElement;
    const basicDiv = document.getElementById("basicSettings") as HTMLElement;
    expect(advancedDiv.style.display).toBe("");
    expect(basicDiv.style.display).toBe("none");
    expect(toggler.checked).toBe(true);
  });
});

describe("infoPointer onclick — missing target is a no-op", () => {
  beforeEach(() => {
    buildDOM();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("does nothing when the 'for' target element does not exist", () => {
    initOptions();
    const pointer = document.querySelector(".infoPointer") as HTMLElement;
    pointer.setAttribute("for", "does-not-exist");

    pointer.onclick!(new MouseEvent("click") as unknown as PointerEvent);

    const target = document.getElementById("infoTarget") as HTMLElement;
    expect(target.style.display).toBe("none");
  });
});
