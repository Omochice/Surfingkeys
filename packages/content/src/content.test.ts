import { flush } from "@sk/test-support/helpers";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

vi.mock("./uiframe", () => ({ default: vi.fn() }));

let registered: { target: EventTarget; args: Parameters<EventTarget["addEventListener"]> }[] = [];
let savedRuntime: Record<string, unknown>;
let responses: Record<string, unknown>;
let sent: string[];
let userEvents: string[];
let answerGetSettings: (settings: Record<string, unknown>) => void;
let failGetSettings: () => void;
let receiveMessage: (message: Record<string, unknown>) => void;
let releaseHeldKeys: (() => void) | undefined;

beforeEach(() => {
  responses = { getState: { state: "enabled" }, tabURLAccessed: { index: 0 } };
  sent = [];
  userEvents = [];

  for (const target of [window, document]) {
    const addEventListener = target.addEventListener.bind(target);
    vi.spyOn(target, "addEventListener").mockImplementation((...args: any[]) => {
      const [type, listener, options] = args;
      registered.push({ target, args: [type, listener, options] });
      addEventListener(type, listener, options);
    });
  }
  document.addEventListener("surfingkeys:user", (event) => {
    userEvents.push((event as CustomEvent).detail[0]);
  });

  const runtime = chrome.runtime as any;
  savedRuntime = { ...runtime };
  runtime.onMessage = {
    addListener: (listener: any) => {
      receiveMessage = (message) => listener(message, {}, () => {});
    },
  };
  runtime.sendMessage = (message: any, respond: (response: unknown) => void) => {
    sent.push(message.action);
    if (message.action === "getSettings") {
      answerGetSettings = (settings) => respond({ settings });
      failGetSettings = () => {
        runtime.lastError = { message: "no background" };
        respond(undefined);
        runtime.lastError = undefined;
      };
    } else if (message.action in responses) {
      respond(responses[message.action]);
    }
  };
});

afterEach(() => {
  // Without this, a test that fails while keys are held would leave the safety timer running.
  releaseHeldKeys?.();
  vi.restoreAllMocks();
  for (const { target, args } of registered) {
    target.removeEventListener(...args);
  }
  registered = [];
  Object.assign(chrome.runtime, savedRuntime);
  Reflect.deleteProperty(window, "frameId");
});

function messageTurn(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

async function settle(): Promise<void> {
  await flush();
  for (let i = 0; i < 12; i++) {
    await messageTurn();
    await flush();
  }
}

async function boot(): Promise<void> {
  vi.resetModules();
  const { start } = await import("./content");
  ({ releaseBufferedKeyEvents: releaseHeldKeys } = await import("@sk/core/mode"));
  start();
  await settle();
}

function pressR(): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "R",
    code: "KeyR",
    keyCode: 82,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(event);
  return event;
}

const tabSwitches = (): string[] =>
  sent.filter((action) => action === "nextTab" || action === "previousTab");

describe("start — keys pressed while the page boots", () => {
  it.each([
    { mappings: "default", settings: {}, action: "nextTab" },
    { mappings: "user's", settings: { basicMappings: { E: "R" } }, action: "previousTab" },
  ])(
    "holds a key until the settings arrive and runs it with the $mappings mappings",
    async ({ settings, action }) => {
      await boot();

      expect(pressR().defaultPrevented).toBe(true);
      expect(tabSwitches()).toEqual([]);

      answerGetSettings(settings);
      await settle();
      expect(tabSwitches()).toEqual([action]);
    },
  );

  it("holds a key until the pending snippet has been applied", async () => {
    await boot();
    pressR();

    answerGetSettings({ showAdvanced: true, isMV3: true, snippets: "x" });
    await settle();
    expect(tabSwitches()).toEqual([]);

    document.dispatchEvent(new CustomEvent("surfingkeys:userSettingsApplied"));
    await settle();
    expect(tabSwitches()).toEqual(["nextTab"]);
  });

  it.each(["disabled", "lurking"])(
    "drops a held key on a page that turns out %s",
    async (state) => {
      responses["getState"] = { state };
      await boot();
      pressR();

      answerGetSettings({});
      await settle();

      expect(tabSwitches()).toEqual([]);
    },
  );

  it("runs the held key and the user script when the settings cannot be loaded", async () => {
    await boot();
    pressR();

    failGetSettings();
    await settle();

    expect(tabSwitches()).toEqual(["nextTab"]);
    expect(userEvents).toEqual(["runUserScript"]);
  });
});

describe("start — user script", () => {
  it("runs once the settings are applied and again when it loads later", async () => {
    await boot();
    expect(userEvents).toEqual([]);

    answerGetSettings({});
    await settle();
    expect(userEvents).toEqual(["runUserScript"]);

    document.dispatchEvent(new CustomEvent("surfingkeys:userScriptReady"));
    expect(userEvents).toEqual(["runUserScript", "runUserScript"]);
  });
});

describe("start — settings saved while the page is open", () => {
  it("applies them without waiting for their snippets", async () => {
    await boot();
    answerGetSettings({});
    await settle();
    const applied = vi.fn();
    document.addEventListener("surfingkeys:userSettingsApplied", applied);

    receiveMessage({
      subject: "settingsUpdated",
      settings: { showAdvanced: true, snippets: "x" },
    });
    await settle();

    expect(applied).toHaveBeenCalledOnce();
  });
});

describe("start — disabled page", () => {
  it("leaves keys to the page", async () => {
    responses["getState"] = { state: "disabled" };
    await boot();
    answerGetSettings({});
    await settle();

    expect(pressR().defaultPrevented).toBe(false);
    expect(tabSwitches()).toEqual([]);
  });
});

describe("start — tab index in the title", () => {
  let observe: MockInstance<MutationObserver["observe"]>;

  beforeEach(() => {
    responses["tabURLAccessed"] = { index: 3 };
    observe = vi.spyOn(MutationObserver.prototype, "observe");
  });

  afterEach(() => {
    observe.mock.contexts.forEach((observer) => observer.disconnect());
    vi.restoreAllMocks();
    document.querySelectorAll("title").forEach((title) => title.remove());
    document.body.replaceChildren();
  });

  const startAtIndex3 = async (): Promise<(index: number) => Promise<void>> => {
    await boot();
    answerGetSettings({});
    await settle();
    return async (index) => {
      receiveMessage({ subject: "tabIndexChange", index });
      await settle();
    };
  };

  const titleElement = (text: string): HTMLTitleElement => {
    const title = document.createElement("title");
    title.textContent = text;
    return title;
  };

  it("leaves a page without a title alone", async () => {
    const moveTo = await startAtIndex3();
    await moveTo(4);

    expect(document.querySelector("title")).toBeNull();
  });

  it("leaves an empty title alone until it has a text", async () => {
    const title = titleElement("");
    document.head.append(title);

    await startAtIndex3();
    expect(title.textContent).toBe("");

    title.append("Late");
    await settle();
    expect(document.title).toBe("3|Late");
  });

  it.each<[string, () => void]>([
    ["appends a title element", () => document.head.append(titleElement("My App"))],
    ["inserts a title element first", () => document.head.prepend(titleElement("My App"))],
    [
      "assigns document.title",
      () => {
        document.title = "My App";
      },
    ],
  ])("keeps the page's name when a page without a title later %s", async (_name, addTitle) => {
    const moveTo = await startAtIndex3();

    addTitle();
    await settle();
    expect(document.title).toBe("3|My App");
    expect(document.querySelectorAll("title")).toHaveLength(1);

    await moveTo(4);
    expect(document.title).toBe("4|My App");
  });

  it.each<[string, (title: HTMLTitleElement) => void]>([
    ["replaces the title element", (title) => title.replaceWith(titleElement("Second"))],
    [
      "rewrites the text node of the title",
      (title) => {
        title.firstChild!.nodeValue = "Second";
      },
    ],
  ])("follows the page when it %s", async (_name, changeTitle) => {
    document.head.append(titleElement("First"));
    const moveTo = await startAtIndex3();
    expect(document.title).toBe("3|First");

    changeTitle(document.querySelector("title")!);
    await settle();
    expect(document.title).toBe("3|Second");

    await moveTo(4);
    expect(document.title).toBe("4|Second");
  });

  it("returns to the first title once the page has removed the one it put before it", async () => {
    document.head.append(titleElement("First"));
    const moveTo = await startAtIndex3();
    const second = titleElement("Second");
    document.head.prepend(second);
    await settle();
    expect(document.title).toBe("3|Second");

    second.remove();
    await settle();
    expect(document.title).toBe("3|First");

    await moveTo(4);
    expect(document.title).toBe("4|First");
  });

  it("puts no index back once the page has removed its title", async () => {
    document.head.append(titleElement("First"));
    const moveTo = await startAtIndex3();

    document.querySelector("title")!.remove();
    await settle();
    await moveTo(4);

    expect(document.querySelector("title")).toBeNull();
  });

  it("does not hide a title the page renders inside its body", async () => {
    const moveTo = await startAtIndex3();

    document.body.append(titleElement("My App"));
    await settle();
    expect(document.title).toBe("My App");

    await moveTo(4);
    expect(document.title).toBe("4|My App");
  });

  it("does not take the title of an inline image for the page's own", async () => {
    document.body.innerHTML = "<svg><title>icon</title></svg>";

    const moveTo = await startAtIndex3();
    expect(document.title).toBe("");
    expect(document.querySelector("svg title")!.textContent).toBe("icon");

    document.head.append(titleElement("My App"));
    await settle();
    await moveTo(4);
    expect(document.title).toBe("4|My App");
    expect(document.querySelector("svg title")!.textContent).toBe("icon");
  });

  it("keeps a title whole that is parsed in two pieces", async () => {
    const readyState = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
    const moveTo = await startAtIndex3();
    const title = titleElement("My Lo");
    document.head.append(title);
    await settle();

    title.firstChild!.nodeValue += "ng title";
    readyState.mockReturnValue("interactive");
    document.dispatchEvent(new Event("DOMContentLoaded"));
    await settle();
    expect(document.title).toBe("3|My Long title");

    await moveTo(4);
    expect(document.title).toBe("4|My Long title");
  });

  it("prefixes a title that is parsed only after the index has arrived", async () => {
    const readyState = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");

    await startAtIndex3();
    document.head.append(titleElement("Late"));
    readyState.mockReturnValue("interactive");
    document.dispatchEvent(new Event("DOMContentLoaded"));
    await settle();

    expect(document.title).toBe("3|Late");
  });

  it("shows the index the tab has moved to while the title was still being parsed", async () => {
    const readyState = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");

    const moveTo = await startAtIndex3();
    await moveTo(4);
    expect(document.querySelector("title")).toBeNull();
    document.head.append(titleElement("Late"));
    readyState.mockReturnValue("interactive");
    document.dispatchEvent(new Event("DOMContentLoaded"));
    await settle();

    expect(document.title).toBe("4|Late");
  });

  it("shows the latest index at once when the tab moves twice in a row", async () => {
    document.head.append(titleElement("My App"));
    const moveTo = await startAtIndex3();

    const moves = [moveTo(4), moveTo(5)];

    expect(document.title).toBe("5|My App");
    await Promise.all(moves);
  });

  it.each<[string, (setTitles: (() => void)[]) => Promise<void>]>([
    [
      "in one task after another",
      async (setTitles) => {
        for (const setTitle of setTitles) {
          setTitle();
          await messageTurn();
        }
      },
    ],
    [
      "between promises",
      async (setTitles) => {
        for (const setTitle of setTitles) {
          setTitle();
          await Promise.resolve();
        }
      },
    ],
  ])("prefixes the last of the titles that a page sets %s", async (_name, run) => {
    document.head.append(titleElement("First"));
    await startAtIndex3();

    await run(
      ["Loading", "33%", "66%", "My App"].map((text) => () => {
        document.title = text;
      }),
    );
    await settle();

    expect(document.title).toBe("3|My App");
  });

  it.each<[string, () => () => void]>([
    [
      "the markup of its head",
      () => {
        const markup = document.head.innerHTML;
        return () => {
          document.head.innerHTML = markup;
        };
      },
    ],
    [
      "a clone of its title element",
      () => {
        const clone = document.querySelector("title")!.cloneNode(true);
        return () => document.querySelector("title")!.replaceWith(clone);
      },
    ],
    [
      "the text of its title",
      () => {
        const text = document.title;
        return () => {
          document.title = text;
        };
      },
    ],
  ])("shows a single index when the page restores %s", async (_name, save) => {
    document.head.append(titleElement("My App"));
    const moveTo = await startAtIndex3();
    const restore = save();
    document.title = "Dialog";
    await settle();
    await moveTo(4);

    restore();
    await settle();

    expect(document.title).toBe("4|My App");
  });

  describe("on a page that corrects every title it did not set", () => {
    const watchTitle = (correct: () => void): { corrections: number } => {
      const page = { corrections: 0 };
      new MutationObserver(() => {
        const found = document.title;
        // Without a cap, two sides that never give in would hang the test run.
        if (page.corrections < 50) {
          correct();
        }
        if (document.title !== found) {
          page.corrections += 1;
        }
      }).observe(document.head, { characterData: true, childList: true, subtree: true });
      return page;
    };

    const pin = (): void => {
      if (document.title !== "My App") {
        document.title = "My App";
      }
    };

    const badge = (): void => {
      if (!document.title.startsWith("(2) ")) {
        document.title = `(2) ${document.title}`;
      }
    };

    it.each([
      { page: "pins its title", watching: "before", correct: pin, shown: "My App" },
      { page: "pins its title", watching: "after", correct: pin, shown: "My App" },
      { page: "keeps a badge", watching: "before", correct: badge, shown: "(2) 5|(2) My App" },
      { page: "keeps a badge", watching: "after", correct: badge, shown: "(2) 5|(2) My App" },
    ])(
      "gives in to a page that $page and watched it $watching us",
      async ({ watching, correct, shown }) => {
        document.head.append(titleElement("My App"));
        correct();
        const early = watching === "before" ? watchTitle(correct) : undefined;
        const moveTo = await startAtIndex3();
        const page = early ?? watchTitle(correct);

        await moveTo(4);
        await moveTo(5);

        expect(document.title).toBe(shown);
        expect(page.corrections).toBeLessThan(50);
      },
    );

    it("follows the title element a page corrected its title with", async () => {
      document.head.append(titleElement("My App"));
      watchTitle(() => {
        if (document.title.startsWith("3|My")) {
          document.querySelector("title")!.replaceWith(titleElement("My App"));
        }
      });
      await startAtIndex3();
      expect(document.title).toBe("My App");

      document.querySelector("title")!.firstChild!.nodeValue = "Second";
      await settle();

      expect(document.title).toBe("3|Second");
    });
  });
});
