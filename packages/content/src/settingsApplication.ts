import type createAPI from "@sk/core/api";
import { conf, mergeConf } from "@sk/core/conf";
import { dispatchSKEvent } from "@sk/core/events";
import KeyboardUtils from "@sk/core/keyboardUtils";
import { showModeStatus } from "@sk/core/mode";
import type createNormal from "@sk/core/normal";
import { reportError } from "@sk/core/report";
import type { TrieMeta } from "@sk/core/trie";
import { notify, request } from "@sk/messaging/runtime";

import type { StoredSettings } from "./storedSettings";

type Api = ReturnType<typeof createAPI>;
type Normal = ReturnType<typeof createNormal>;

const replacedMetas = new WeakMap<Normal["mappings"], Map<string, TrieMeta[]>>();

/**
 * Apply key remappings given as `{ originKey: newKey }`. Swaps such as `{ a: "b", b: "a" }` keep
 * both actions, and an empty `newKey` removes the mapping.
 */
export function applyBasicMappings(
  api: Api,
  normal: Normal,
  mappings: Record<string, string>,
): void {
  const { encodeKeystroke } = KeyboardUtils;
  const trie = normal.mappings;
  // Mapping on top of the previous application would move actions it already moved once more.
  for (const [key, metas] of replacedMetas.get(trie) ?? []) {
    trie.remove(key);
    for (const meta of metas) {
      trie.add(meta.word, meta);
    }
  }
  const replaced = new Map<string, TrieMeta[]>();
  for (const [originKey, newKey] of Object.entries(mappings)) {
    if (newKey != null) {
      const key = encodeKeystroke(newKey || originKey);
      replaced.set(key, trie.find(key)?.getMetas(() => true) ?? []);
    }
  }
  replacedMetas.set(trie, replaced);
  // Removing a disabled key while mapping would also drop an action already moved onto it.
  for (const originKey in mappings) {
    if (mappings[originKey] === "") {
      normal.mappings.remove(encodeKeystroke(originKey));
    }
  }
  const originKeys = new Set(Object.keys(mappings));
  const originMappings: Record<string, TrieMeta> = {};
  for (const originKey in mappings) {
    const newKey = mappings[originKey];
    if (!newKey) {
      continue;
    }
    // Mapping over `newKey` first would lose the meta its own entry in `mappings` still needs.
    if (originKeys.has(newKey)) {
      const target = normal.mappings.find(encodeKeystroke(newKey));
      if (target?.meta) {
        originMappings[newKey] = target.meta;
      }
    }
    if (Object.hasOwn(originMappings, originKey)) {
      const meta = originMappings[originKey];
      if (meta != null) {
        normal.mappings.add(encodeKeystroke(newKey), meta);
      }
    } else {
      api.map(newKey, originKey);
    }
  }
}

function restoreRegExp(value: unknown): unknown {
  if (
    value == null ||
    typeof value !== "object" ||
    value instanceof RegExp ||
    !("source" in value) ||
    typeof value.source !== "string"
  ) {
    return value;
  }
  const flags = "flags" in value ? value.flags : undefined;
  return new RegExp(value.source, typeof flags === "string" ? flags : undefined);
}

/** Turn the named setting back into a RegExp when it holds a serialized `{ source, flags }`. */
export function ensureRegex(regexName: string): void {
  const settings: Record<string, unknown> = conf;
  const value = settings[regexName];
  settings[regexName] = Array.isArray(value) ? value.map(restoreRegExp) : restoreRegExp(value);
}

function applyRuntimeConf(normal: Normal): Promise<void> {
  ensureRegex("prevLinkRegex");
  ensureRegex("nextLinkRegex");
  // Restoring blocklistPattern and lurkingPattern too would fail the getState request below, because
  // Chrome sends a RegExp as an empty object.
  ensureRegex("textAnchorPattern");
  ensureRegex("pageUrlRegex");
  ensureRegex("clickablePattern");
  return request<{ state: string }>("getState", {
    blocklistPattern: conf.blocklistPattern || undefined,
    lurkingPattern: conf.lurkingPattern || undefined,
  }).then((resp) => {
    let state = resp.state;
    if (state === "disabled") {
      normal.disable();
      dispatchSKEvent("front", ["showStatus", [undefined, undefined, ""]]);
    } else if (state === "lurking") {
      state = normal.startLurk();
    } else {
      normal.enable();
      showModeStatus();
    }

    if (window === top) {
      notify("setSurfingkeysIcon", {
        status: state,
      });
      dispatchSKEvent("front", ["showStatus", [undefined, undefined, ""]]);
    }
  }, reportError);
}

/**
 * Applies the stored settings. Resolves once the page is known to be enabled, lurking or disabled
 * under all of them, a pending snippet's included.
 */
export function applySettings(api: Api, normal: Normal, stored: StoredSettings): Promise<void> {
  mergeConf(stored);
  if ("findHistory" in stored) {
    // Guard against a non-array findHistory from malformed stored settings.
    const findHistory = Array.isArray(stored.findHistory) ? stored.findHistory : [];
    conf.lastQuery = findHistory[0] ?? "";
  }
  // The user script's match patterns exclude the extension's own pages.
  const onExtensionPage = document.location.href.startsWith(chrome.runtime.getURL("/"));
  const snippetsPending = Boolean(stored.showAdvanced && stored.snippets && !onExtensionPage);
  // A snippet can still change the conf the runtime state is derived from, so derive it again once
  // the snippet has been applied.
  const snippetApplied = new Promise<void>((resolve) => {
    if (snippetsPending) {
      document.addEventListener(
        "surfingkeys:userSettingsApplied",
        () => {
          resolve(applyRuntimeConf(normal));
        },
        { once: true },
      );
    }
  });
  if (!stored.showAdvanced) {
    if (stored.basicMappings) {
      applyBasicMappings(api, normal, stored.basicMappings);
    }
    if (stored.disabledSearchAliases) {
      for (const key in stored.disabledSearchAliases) {
        api.removeSearchAlias(key);
      }
    }
  }

  const storedApplied = applyRuntimeConf(normal);
  if (snippetsPending) {
    return snippetApplied;
  }
  dispatchSKEvent("userSettingsApplied");
  return storedApplied;
}
