import KeyboardUtils from "@sk/core/keyboardUtils";
import Trie from "@sk/core/trie";
import { mapInMode } from "@sk/core/utils";
import { runtime } from "@sk/messaging/runtime";
import { flush } from "@sk/test-support/helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyBasicMappings, applySettings, ensureRegex } from "./settingsApplication";

// The fakes expose only what the helpers call; `any` keeps the structural surplus of the real
// Api/Normal types from forcing a full implementation.

type FakeApi = any;
type FakeNormal = any;

function makeFakeApi(): FakeApi {
  return {
    map: vi.fn<(a: string, b: string) => void>(),
    removeSearchAlias: vi.fn<(a: string) => void>(),
  };
}

function makeFakeNormal(trie = new Trie()): FakeNormal {
  return {
    mappings: trie,
    disable: vi.fn(),
    enable: vi.fn(),
    startLurk: vi.fn(() => "lurking"),
  };
}

function makeMappedModes(keys: string[]): {
  api: FakeApi;
  normal: FakeNormal;
  actionOf: (key: string) => unknown;
} {
  const trie = new Trie();
  for (const key of keys) {
    trie.add(KeyboardUtils.encodeKeystroke(key), { annotation: `action of ${key}` });
  }
  const normal = makeFakeNormal(trie);
  const api = makeFakeApi();
  api.map.mockImplementation((newKeystroke: string, oldKeystroke: string) => {
    mapInMode(normal, { newKeystroke, oldKeystroke }, true);
  });
  return {
    api,
    normal,
    actionOf: (key) => trie.find(KeyboardUtils.encodeKeystroke(key))?.meta?.annotation,
  };
}

describe("ensureRegex", () => {
  let savedNextLinkRegex: RegExp;
  let savedPrevLinkRegex: RegExp;

  beforeEach(() => {
    savedNextLinkRegex = runtime.conf.nextLinkRegex;
    savedPrevLinkRegex = runtime.conf.prevLinkRegex;
  });

  afterEach(() => {
    runtime.conf.nextLinkRegex = savedNextLinkRegex;
    runtime.conf.prevLinkRegex = savedPrevLinkRegex;
  });

  it("rehydrates a serialized {source, flags} object into a real RegExp", () => {
    // A RegExp that has been through JSON.stringify/parse arrives as exactly this shape.
    (runtime.conf as Record<string, unknown>)["nextLinkRegex"] = {
      source: "next",
      flags: "i",
    };

    ensureRegex("nextLinkRegex");

    expect(runtime.conf.nextLinkRegex).toBeInstanceOf(RegExp);
    expect(runtime.conf.nextLinkRegex.source).toBe("next");
    expect(runtime.conf.nextLinkRegex.flags).toBe("i");
  });

  it("leaves a real RegExp instance untouched", () => {
    const original = /keep-me/gi;
    runtime.conf.nextLinkRegex = original;

    ensureRegex("nextLinkRegex");

    expect(runtime.conf.nextLinkRegex).toBe(original);
  });

  it("does nothing when the field is undefined", () => {
    (runtime.conf as Record<string, unknown>)["prevLinkRegex"] = undefined;

    ensureRegex("prevLinkRegex");

    expect((runtime.conf as Record<string, unknown>)["prevLinkRegex"]).toBeUndefined();
  });
});

describe("applyBasicMappings", () => {
  it("calls api.map for a straightforward key remap", () => {
    const api = makeFakeApi();
    const normal = makeFakeNormal();

    applyBasicMappings(api, normal, { j: "k" });

    expect(api.map).toHaveBeenCalledOnce();
    expect(api.map).toHaveBeenCalledWith("k", "j");
  });

  it("removes the original key when the new key is an empty string", () => {
    const trie = new Trie();
    trie.add("j", { annotation: "scroll down" });
    const api = makeFakeApi();
    const normal = makeFakeNormal(trie);

    applyBasicMappings(api, normal, { j: "" });

    expect(trie.find("j")).toBeUndefined();
    expect(api.map).not.toHaveBeenCalled();
  });

  it("disables a key written with a modifier", () => {
    const { api, normal, actionOf } = makeMappedModes(["<Ctrl-6>"]);

    applyBasicMappings(api, normal, { "<Ctrl-6>": "" });

    expect(actionOf("<Ctrl-6>")).toBeUndefined();
  });

  it("swaps a plain key with a key written with a modifier", () => {
    const { api, normal, actionOf } = makeMappedModes(["d", "<Ctrl-6>"]);

    applyBasicMappings(api, normal, { d: "<Ctrl-6>", "<Ctrl-6>": "d" });

    expect(actionOf("d")).toBe("action of <Ctrl-6>");
    expect(actionOf("<Ctrl-6>")).toBe("action of d");
  });

  it("moves an action onto a key whose own action is disabled", () => {
    const { api, normal, actionOf } = makeMappedModes(["E", "x"]);

    applyBasicMappings(api, normal, { E: "x", x: "" });

    expect(actionOf("x")).toBe("action of E");
  });

  it("handles a swap by preserving the meta of the key that would be overwritten", () => {
    const trie = new Trie();
    const metaA = { annotation: "action-a" };
    const metaB = { annotation: "action-b" };
    trie.add("a", metaA);
    trie.add("b", metaB);

    const api = makeFakeApi();
    const normal = makeFakeNormal(trie);

    applyBasicMappings(api, normal, { a: "b", b: "a" });

    // Slot "a" must end up carrying metaB's annotation, not metaA's: that is what proves the
    // meta of the key about to be overwritten was snapshotted before the swap completed.
    expect(trie.find("a")?.meta?.annotation).toBe(metaB.annotation);
    expect(api.map).toHaveBeenCalledWith("b", "a");
  });

  it("exchanges two keys when the swap is saved one key at a time", () => {
    const { api, normal, actionOf } = makeMappedModes(["d", "e"]);

    applyBasicMappings(api, normal, { d: "e" });
    applyBasicMappings(api, normal, { d: "e", e: "d" });

    expect(actionOf("d")).toBe("action of e");
    expect(actionOf("e")).toBe("action of d");
  });

  it("keeps a finished swap when the same mappings are applied again", () => {
    const { api, normal, actionOf } = makeMappedModes(["d", "e"]);

    applyBasicMappings(api, normal, { d: "e", e: "d" });
    applyBasicMappings(api, normal, { d: "e", e: "d" });

    expect(actionOf("d")).toBe("action of e");
    expect(actionOf("e")).toBe("action of d");
  });

  it("gives back every action a withdrawn mapping replaced", () => {
    const { api, normal, actionOf } = makeMappedModes(["d", "x", "gg", "g0"]);

    applyBasicMappings(api, normal, { d: "g", x: "" });
    applyBasicMappings(api, normal, {});

    expect(actionOf("g")).toBeUndefined();
    expect(actionOf("gg")).toBe("action of gg");
    expect(actionOf("g0")).toBe("action of g0");
    expect(actionOf("x")).toBe("action of x");
  });

  it("leaves a key alone that was unmapped after its action was copied", () => {
    const { api, normal, actionOf } = makeMappedModes(["sg"]);

    applyBasicMappings(api, normal, { sg: "k" });
    normal.mappings.remove("sg");
    applyBasicMappings(api, normal, {});

    expect(actionOf("sg")).toBeUndefined();
  });

  it("skips entries where the new key is null/undefined", () => {
    const api = makeFakeApi();
    const normal = makeFakeNormal();

    // TypeScript typing forbids null here so we cast through unknown.
    applyBasicMappings(api, normal, {
      j: null as unknown as string,
    });

    expect(api.map).not.toHaveBeenCalled();
  });

  it("handles multiple independent remaps in one call", () => {
    const api = makeFakeApi();
    const normal = makeFakeNormal();

    applyBasicMappings(api, normal, { a: "b", c: "d" });

    expect(api.map).toHaveBeenCalledTimes(2);
    expect(api.map).toHaveBeenCalledWith("b", "a");
    expect(api.map).toHaveBeenCalledWith("d", "c");
  });
});

describe("applySettings", () => {
  let savedSmartCase: boolean;
  let savedLastQuery: string;
  let savedScrollStepSize: number;

  beforeEach(() => {
    savedSmartCase = runtime.conf.smartCase;
    savedLastQuery = runtime.conf.lastQuery;
    savedScrollStepSize = runtime.conf.scrollStepSize;
  });

  afterEach(() => {
    runtime.conf.smartCase = savedSmartCase;
    runtime.conf.lastQuery = savedLastQuery;
    runtime.conf.scrollStepSize = savedScrollStepSize;
  });

  it("merges known keys from StoredSettings onto runtime.conf", () => {
    const api = makeFakeApi();
    const normal = makeFakeNormal();

    applySettings(api, normal, {
      smartCase: false,
      scrollStepSize: 42,
      showAdvanced: false,
    });

    expect(runtime.conf.smartCase).toBe(false);
    expect(runtime.conf.scrollStepSize).toBe(42);
  });

  it("ignores keys not present in runtime.conf", () => {
    const api = makeFakeApi();
    const normal = makeFakeNormal();
    const before = { ...(runtime.conf as Record<string, unknown>) };

    applySettings(api, normal, {
      unknownSettingXYZ: "should-be-ignored",
      showAdvanced: false,
    });

    expect((runtime.conf as Record<string, unknown>)["unknownSettingXYZ"]).toBeUndefined();
    expect(runtime.conf.smartCase).toBe(before["smartCase"]);
  });

  it("sets lastQuery from the first findHistory entry", () => {
    const api = makeFakeApi();
    const normal = makeFakeNormal();

    applySettings(api, normal, {
      findHistory: ["first-search", "second-search"],
      showAdvanced: false,
    });

    expect(runtime.conf.lastQuery).toBe("first-search");
  });

  it("sets lastQuery to empty string when findHistory is empty", () => {
    const api = makeFakeApi();
    const normal = makeFakeNormal();
    runtime.conf.lastQuery = "old-query";

    applySettings(api, normal, {
      findHistory: [],
      showAdvanced: false,
    });

    expect(runtime.conf.lastQuery).toBe("");
  });

  it("calls api.removeSearchAlias for each entry in disabledSearchAliases (non-advanced)", () => {
    const api = makeFakeApi();
    const normal = makeFakeNormal();

    applySettings(api, normal, {
      showAdvanced: false,
      disabledSearchAliases: { g: "Google", d: "DuckDuckGo" },
    });

    expect(api.removeSearchAlias).toHaveBeenCalledWith("g");
    expect(api.removeSearchAlias).toHaveBeenCalledWith("d");
  });

  it("delegates basicMappings to applyBasicMappings when not in advanced mode", () => {
    const api = makeFakeApi();
    const normal = makeFakeNormal();

    applySettings(api, normal, {
      showAdvanced: false,
      basicMappings: { a: "b" },
    });

    expect(api.map).toHaveBeenCalledWith("b", "a");
  });

  it("skips basicMappings and disabledSearchAliases in advanced mode", () => {
    const api = makeFakeApi();
    const normal = makeFakeNormal();

    applySettings(api, normal, {
      showAdvanced: true,
      basicMappings: { a: "b" },
      disabledSearchAliases: { g: "Google" },
    });

    expect(api.map).not.toHaveBeenCalled();
    expect(api.removeSearchAlias).not.toHaveBeenCalled();
  });
});

describe("applySettings completion", () => {
  let steps: string[];
  let respondToGetState: ((response: unknown) => void)[];

  beforeEach(() => {
    steps = [];
    respondToGetState = [];
    vi.spyOn(chrome.runtime, "sendMessage").mockImplementation((...args: any[]) => {
      const [message, respond] = args;
      if (message.action === "getState") {
        respondToGetState.push(respond);
      }
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function applyAndRecord(stored: Parameters<typeof applySettings>[2]): void {
    const normal = makeFakeNormal();
    normal.enable.mockImplementation(() => steps.push("enable"));
    normal.disable.mockImplementation(() => steps.push("disable"));
    normal.startLurk.mockImplementation(() => {
      steps.push("lurk");
      return "lurking";
    });
    applySettings(makeFakeApi(), normal, stored).then(() => steps.push("done"));
  }

  it.each([
    { state: "disabled", applied: "disable" },
    { state: "lurking", applied: "lurk" },
    { state: "enabled", applied: "enable" },
  ])("waits until the page is known to be $state", async ({ state, applied }) => {
    applyAndRecord({});
    await flush();
    expect(steps).toEqual([]);

    respondToGetState[0]?.({ state });
    await flush();
    expect(steps).toEqual([applied, "done"]);
  });

  it("waits for a pending snippet and the state derived from it", async () => {
    applyAndRecord({
      showAdvanced: true,
      isMV3: true,
      snippets: "settings.blocklistPattern = /./;",
    });
    respondToGetState[0]?.({ state: "enabled" });
    await flush();
    expect(steps).toEqual(["enable"]);

    document.dispatchEvent(new CustomEvent("surfingkeys:userSettingsApplied"));
    await flush();
    expect(steps).toEqual(["enable"]);

    respondToGetState[1]?.({ state: "disabled" });
    await flush();
    expect(steps).toEqual(["enable", "disable", "done"]);
  });

  it("does not wait forever when the state cannot be fetched", async () => {
    applyAndRecord({});

    chrome.runtime.lastError = { message: "no background" };
    respondToGetState[0]?.(undefined);
    Reflect.deleteProperty(chrome.runtime, "lastError");
    await flush();

    expect(steps).toEqual(["done"]);
  });
});

describe("applySettings userSettingsApplied event", () => {
  let applied: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    applied = vi.fn();
    document.addEventListener("surfingkeys:userSettingsApplied", applied);
  });

  afterEach(() => {
    document.removeEventListener("surfingkeys:userSettingsApplied", applied);
  });

  it("announces completion when no snippet is involved", () => {
    applySettings(makeFakeApi(), makeFakeNormal(), { showAdvanced: false });

    expect(applied).toHaveBeenCalledTimes(1);
  });

  it("announces completion in advanced mode when there are no snippets to run", () => {
    applySettings(makeFakeApi(), makeFakeNormal(), { showAdvanced: true });

    expect(applied).toHaveBeenCalledTimes(1);
  });

  it("stays silent while the user script still has snippets to apply", () => {
    const api = makeFakeApi();

    applySettings(api, makeFakeNormal(), {
      showAdvanced: true,
      snippets: "api.map('H', 'S');",
    });

    expect(api.map).not.toHaveBeenCalled();
    expect(applied).not.toHaveBeenCalled();
  });
});

describe("applySettings with patterns set by a snippet", () => {
  let savedTextAnchorPattern: RegExp;
  let savedPageUrlRegex: (string | RegExp)[];

  beforeEach(() => {
    savedTextAnchorPattern = runtime.conf.textAnchorPattern;
    savedPageUrlRegex = runtime.conf.pageUrlRegex;
  });

  afterEach(() => {
    runtime.conf.textAnchorPattern = savedTextAnchorPattern;
    runtime.conf.pageUrlRegex = savedPageUrlRegex;
  });

  it("turns serialized patterns into working RegExps once the snippet has been applied", () => {
    const conf = runtime.conf as Record<string, unknown>;
    applySettings(makeFakeApi(), makeFakeNormal(), { showAdvanced: true, snippets: "snippet" });

    conf["textAnchorPattern"] = { source: String.raw`QQ\w+`, flags: "g" };
    conf["pageUrlRegex"] = [{ source: String.raw`(list-)(\d+)(\.html)`, flags: "i" }, "(p=)(1)()"];
    document.dispatchEvent(new CustomEvent("surfingkeys:userSettingsApplied"));

    expect(runtime.conf.textAnchorPattern).toEqual(/QQ\w+/g);
    expect(runtime.conf.pageUrlRegex).toEqual([/(list-)(\d+)(\.html)/i, "(p=)(1)()"]);
  });
});
