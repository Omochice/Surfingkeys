import type { EngineEnv } from "./engineEnv";
import { dispatchSKEvent } from "./events";
import { type FeatureGroup, isFeatureGroup } from "./featureGroup";
import KeyboardUtils from "./keyboardUtils";
import type { Keymap } from "./keymap";
import type { ModeContext } from "./modeGraph";
import { specialKeys } from "./specialKeys";
import Trie from "./trie";
import {
  constructSearchURL,
  getClickableElements,
  initSKFunctionListener,
  isElementPartiallyInViewport,
  mapInMode,
  normalizeAnnotation,
  showBanner,
  showPopup,
} from "./utils";

type ModeWithMappings = { name: string; mappings: Trie };

type KeyTarget = {
  // eslint-disable-next-line typescript/no-explicit-any -- user keypress handler; `unknown[]` would reject callbacks with typed parameters
  code: (...args: any[]) => void;
  repeatIgnore?: boolean;
  takesCount?: boolean;
  group?: FeatureGroup;
  annotation?: string | string[];
};
export type MapOptions = {
  /** Help text shown by `?`; omitting it leaves the mapping out of the help. */
  annotation?: string | string[];
  /** Restricts the mapping to pages whose URL or origin matches. */
  domain?: RegExp;
  /** Whether this action can be repeated by the dot command. */
  repeatIgnore?: boolean;
  /** Whether a single run covers the typed count, so that the action is not run that many times. */
  takesCount?: boolean;
  codeHasParameter?: boolean;
  /** The help section this mapping is listed under; defaults by mode, and Misc for normal mode. */
  group?: FeatureGroup;
};

export type SearchSelectedWithOptions = {
  onlyThisSite?: boolean;
  /** Opens the omnibar on the query instead of searching at once. */
  interactive?: boolean;
  /** Replaces `searchUrl` in interactive mode. */
  alias?: string;
};

export type DomainOptions = {
  domain?: RegExp;
};

export type RemapInModeOptions = DomainOptions & {
  /** Overrides the annotation of `oldKeystroke`. */
  annotation?: string;
};

export type RemapOptions = RemapInModeOptions & {
  /** Only read for a `:command` `oldKeystroke`; a key alias keeps the section of its key. */
  group?: FeatureGroup;
};

export type SearchAliasKeyOptions = {
  /** `<searchLeaderKey><alias>` searches the selection with the engine, without the omnibar. */
  searchLeaderKey?: string;
  /** `<searchLeaderKey><onlyThisSiteKey><alias>` limits that search to the current site. */
  onlyThisSiteKey?: string;
};

export type SearchAliasOptions = SearchAliasKeyOptions & {
  /** The caption shown in front of the omnibar. */
  prompt?: string;
  /** Fetches the omnibar's suggestions; takes the query the same way `searchUrl` does. */
  suggestionUrl?: string;
  /** Turns the response from `suggestionUrl` into the list of suggestions. */
  // eslint-disable-next-line typescript/no-explicit-any -- `unknown` parameters would reject parsers typed for their own engine
  parseSuggestion?: (...args: any[]) => unknown;
  skipMaps?: boolean;
  faviconUrl?: string;
};

type MapkeyTarget = {
  mode: ModeWithMappings;
  // The section a mapping of this mode gets when it names none. Visual and Insert each own one,
  // while Normal has no section of its own, because the built-in normal mappings are filed by
  // topic, so its mappings land in Misc rather than under a heading that would misdescribe them.
  defaultGroup: FeatureGroup;
};

function userFunctionCaller(name: string, options: MapOptions): (key: string) => void {
  if (options.codeHasParameter) {
    return (key) => {
      dispatchSKEvent("user", ["callUserFunction", name, key]);
    };
  }
  return () => {
    dispatchSKEvent("user", ["callUserFunction", name]);
  };
}

function createAPI(ctx: ModeContext, env: EngineEnv) {
  const { clipboard, insert, normal, hints, visual, front } = ctx;
  const { notify, isInUIFrame, tabOpenLink, log: LOG } = env;
  // registerInlineQuery is exposed as a callable API entry, so it needs a function value rather than
  // a guarded call. The iframe front omits it (inline queries act on the hosting page, which the
  // iframe lacks), so it falls back to a no-op there instead of registering an undefined handler.
  const registerInlineQuery = front.registerInlineQuery ?? (() => {});
  const normalTarget: MapkeyTarget = {
    mode: normal,
    defaultGroup: "misc",
  };
  const visualTarget: MapkeyTarget = {
    mode: visual,
    defaultGroup: "visualMode",
  };
  const insertTarget: MapkeyTarget = {
    mode: insert,
    defaultGroup: "insertMode",
  };
  function createKeyTarget(
    // eslint-disable-next-line typescript/no-explicit-any -- user keypress handler; `unknown[]` would reject callbacks with typed parameters
    code: (...args: any[]) => void,
    options: {
      annotation: string | string[] | null;
      group: FeatureGroup | undefined;
      repeatIgnore?: boolean | undefined;
      takesCount?: boolean | undefined;
    },
  ): KeyTarget {
    const { annotation, group, repeatIgnore, takesCount } = options;
    const keybound: KeyTarget = {
      code: code,
    };
    if (repeatIgnore) {
      keybound.repeatIgnore = repeatIgnore;
    }
    if (takesCount) {
      keybound.takesCount = takesCount;
    }
    if (group != null) {
      keybound.group = group;
    }
    if (annotation != null) {
      keybound.annotation = normalizeAnnotation(annotation);
    }

    return keybound;
  }

  function isDomainApplicable(domain?: RegExp): boolean {
    if (domain == null) {
      return true;
    }
    return domain.test(document.location.href) || domain.test(window.origin);
  }

  function mapkeyInMode(
    target: MapkeyTarget,
    keys: string,
    binding: {
      // eslint-disable-next-line typescript/no-explicit-any -- user keypress handler; `unknown[]` would reject callbacks with typed parameters
      jscode: (...args: any[]) => void;
      options?: MapOptions | undefined;
    },
  ): void {
    const { mode, defaultGroup } = target;
    const { jscode } = binding;
    const options = binding.options || {};
    // Left undefined, it would print as "undefined" in the override warning below and in the repeat
    // confirmation.
    const annotation = options.annotation ?? "";
    if (isDomainApplicable(options.domain)) {
      keys = KeyboardUtils.encodeKeystroke(keys);
      const old = mode.mappings.remove(keys);
      if (old) {
        let warning;
        if (old.meta) {
          warning = `${old.meta.word} for [${old.meta.annotation}] is overridden by [${annotation}].`;
        } else {
          warning = old
            .getMetas(() => true)
            .map((meta) => {
              return `${meta.word} for [${meta.annotation}] is overridden by [${annotation}].`;
            });
        }
        LOG("warn", warning);
      } else if (keys.length > 1) {
        let p = keys.slice(0, -1);
        while (p.length > 0) {
          const node = mode.mappings.find(p);
          if (node && node.meta) {
            LOG("warn", `${node.meta.word} for [${node.meta.annotation}] precedes ${keys}.`);
            return;
          }
          p = p.slice(0, -1);
        }
      }
      // A user snippet is plain JavaScript, so a mistyped group reaches here as an ordinary string.
      // Saying so and falling back beats dropping the mapping out of the help without a word.
      const requested = options.group;
      const group = isFeatureGroup(requested) ? requested : defaultGroup;
      if (requested != null && group !== requested) {
        LOG("warn", `${keys} names no help section [${requested}]; listing it under ${group}.`);
      }
      const keybound = createKeyTarget(jscode, {
        annotation,
        group,
        repeatIgnore: options.repeatIgnore,
        takesCount: options.takesCount,
      });
      mode.mappings.add(keys, keybound);
    }
  }

  /** Map keys in normal mode; a `jscode` that takes a parameter is fed the next pressed key. */
  function mapkey(
    keys: string,
    // eslint-disable-next-line typescript/no-explicit-any -- user keypress handler; `unknown[]` would reject callbacks with typed parameters
    jscode: (...args: any[]) => void,
    options?: MapOptions,
  ): void {
    mapkeyInMode(normalTarget, keys, { jscode, options });
  }

  /** Map keys in visual mode, as {@link mapkey} does in normal mode. */
  function vmapkey(
    keys: string,
    // eslint-disable-next-line typescript/no-explicit-any -- user keypress handler; `unknown[]` would reject callbacks with typed parameters
    jscode: (...args: any[]) => void,
    options?: MapOptions,
  ): void {
    mapkeyInMode(visualTarget, keys, { jscode, options });
  }

  /** Map keys in insert mode, as {@link mapkey} does in normal mode. */
  function imapkey(
    keys: string,
    // eslint-disable-next-line typescript/no-explicit-any -- user keypress handler; `unknown[]` would reject callbacks with typed parameters
    jscode: (...args: any[]) => void,
    options?: MapOptions,
  ): void {
    mapkeyInMode(insertTarget, keys, { jscode, options });
  }

  /** Map a key sequence in normal mode to the action of `oldKeystroke`, or to a `:command`. */
  function map(newKeystroke: string, oldKeystroke: string, options?: RemapOptions): void {
    const { domain, annotation, group } = options ?? {};
    if (isDomainApplicable(domain)) {
      if (oldKeystroke[0] === ":" && oldKeystroke.length > 1) {
        const cmdline = oldKeystroke.slice(1);
        const keybound = createKeyTarget(
          () => {
            if (front.executeCommand == null) {
              LOG("warn", `:${cmdline} is not available in this frame.`);
              return;
            }
            front.executeCommand(cmdline);
          },
          {
            annotation: annotation ?? null,
            // There is no source mapping to take a section from, unlike the alias branch below.
            group: group ?? "misc",
          },
        );
        normal.mappings.add(KeyboardUtils.encodeKeystroke(newKeystroke), keybound);
      } else {
        if (mapInMode(normal, { newKeystroke, oldKeystroke, annotation }, isInUIFrame()) != null) {
          return;
        }
        const specialKey = specialKeys[oldKeystroke];
        if (specialKey != null) {
          specialKey.push(newKeystroke);
          dispatchSKEvent("front", ["addMapkey", "Mode", newKeystroke, oldKeystroke]);
        } else {
          LOG("warn", `${oldKeystroke} not found in normal mode.`);
        }
      }
    }
  }

  /** Unmap a key sequence in normal mode. */
  function unmap(keystroke: string, options?: DomainOptions): void {
    const { domain } = options ?? {};
    if (isDomainApplicable(domain)) {
      const oldMap = normal.mappings.find(KeyboardUtils.encodeKeystroke(keystroke));
      if (oldMap) {
        normal.mappings.remove(KeyboardUtils.encodeKeystroke(keystroke));
      } else {
        for (const k in specialKeys) {
          const keys = specialKeys[k];
          if (keys == null) {
            continue;
          }
          const idx = keys.indexOf(keystroke);
          if (idx !== -1) {
            keys.splice(idx, 1);
          }
        }
      }
    }
  }

  /** Unmap every key sequence of normal and insert mode except `keystrokes`. */
  function unmapAllExcept(keystrokes: string[], options?: DomainOptions): void {
    const { domain } = options ?? {};
    if (isDomainApplicable(domain)) {
      const modes: (ModeWithMappings & { keymap: Pick<Keymap, "reset"> })[] = [normal, insert];
      modes.forEach((mode) => {
        const mappings = new Trie();
        keystrokes = keystrokes || [];
        for (const keystroke of keystrokes) {
          const ks = KeyboardUtils.encodeKeystroke(keystroke);
          const node = mode.mappings.find(ks);
          if (node) {
            mappings.add(ks, node.meta!);
          }
        }
        mode.mappings = mappings;
        mode.keymap.reset();
      });
    }
  }

  /** Map a key sequence in insert mode to the action of `oldKeystroke`. */
  function imap(newKeystroke: string, oldKeystroke: string, options?: RemapInModeOptions): void {
    const { domain, annotation } = options ?? {};
    if (isDomainApplicable(domain)) {
      mapInMode(insert, { newKeystroke, oldKeystroke, annotation }, isInUIFrame());
    }
  }

  /** Unmap a key sequence in insert mode. */
  function iunmap(keystroke: string, options?: DomainOptions): void {
    const { domain } = options ?? {};
    if (isDomainApplicable(domain)) {
      insert.mappings.remove(KeyboardUtils.encodeKeystroke(keystroke));
    }
  }

  /** Map a key sequence in the omnibar to the action of `oldKeystroke`. */
  function cmap(newKeystroke: string, oldKeystroke: string, options?: DomainOptions): void {
    const { domain } = options ?? {};
    if (isDomainApplicable(domain)) {
      dispatchSKEvent("front", ["addMapkey", "Omnibar", newKeystroke, oldKeystroke]);
    }
  }

  /** Unmap a key sequence in the omnibar. */
  function cunmap(keystroke: string, options?: DomainOptions): void {
    const { domain } = options ?? {};
    if (isDomainApplicable(domain)) {
      dispatchSKEvent("front", ["removeMapkey", "Omnibar", keystroke]);
    }
  }

  /** Map a key sequence in visual mode to the action of `oldKeystroke`. */
  function vmap(newKeystroke: string, oldKeystroke: string, options?: RemapInModeOptions): void {
    const { domain, annotation } = options ?? {};
    if (isDomainApplicable(domain)) {
      mapInMode(visual, { newKeystroke, oldKeystroke, annotation }, isInUIFrame());
    }
  }

  /** Unmap a key sequence in visual mode. */
  function vunmap(keystroke: string, options?: DomainOptions): void {
    const { domain } = options ?? {};
    if (isDomainApplicable(domain)) {
      visual.mappings.remove(KeyboardUtils.encodeKeystroke(keystroke));
    }
  }

  /** Map a key sequence in lurk mode to the action of `oldKeystroke`. */
  function lmap(newKeystroke: string, oldKeystroke: string, options?: DomainOptions): void {
    const { domain } = options ?? {};
    if (isDomainApplicable(domain)) {
      normal.addLurkMap(newKeystroke, oldKeystroke);
    }
  }

  /**
   * Add a search engine reachable from the omnibar and from `searchLeaderKey` + `alias`.
   *
   * @param searchUrl The query is appended, or replaces `{0}` or `%s` when the URL holds one.
   * @throws When `alias` contains a non-ASCII character.
   */
  function addSearchAlias(alias: string, searchUrl: string, options?: SearchAliasOptions): void {
    if (![...alias].every((c) => c.charCodeAt(0) <= 0x7f)) {
      throw `Invalid alias ${alias}, which must be ASCII characters.`;
    }
    const { prompt = alias, suggestionUrl, parseSuggestion, skipMaps, faviconUrl } = options ?? {};
    const searchLeaderKey = options?.searchLeaderKey || "s";
    const onlyThisSiteKey = options?.onlyThisSiteKey || "o";
    if (!isInUIFrame() && front.addSearchAlias) {
      front.addSearchAlias(alias, searchUrl, {
        prompt,
        suggestionUrl,
        parseSuggestion,
        faviconUrl,
      });
    }
    if (skipMaps) {
      return;
    }
    function ssw() {
      searchSelectedWith(searchUrl);
    }
    mapkey(searchLeaderKey + alias, ssw, {
      annotation: ["Search selected with {0}", prompt],
      group: "searchSelectedWith",
    });
    mapkey(
      "o" + alias,
      () => {
        front.openOmnibar({ type: "SearchEngine", extra: alias });
      },
      { annotation: ["Open Omnibar for {0} Search", prompt], group: "omnibar" },
    );
    vmapkey(searchLeaderKey + alias, ssw);
    function ssw2() {
      searchSelectedWith(searchUrl, { onlyThisSite: true });
    }
    mapkey(searchLeaderKey + onlyThisSiteKey + alias, ssw2);
    vmapkey(searchLeaderKey + onlyThisSiteKey + alias, ssw2);

    const capitalAlias = alias.toUpperCase();
    if (capitalAlias !== alias) {
      const ssw4 = () => {
        searchSelectedWith(searchUrl, { interactive: true, alias });
      };
      mapkey(searchLeaderKey + capitalAlias, ssw4);
      vmapkey(searchLeaderKey + capitalAlias, ssw4);
      const ssw5 = () => {
        searchSelectedWith(searchUrl, { onlyThisSite: true, interactive: true, alias });
      };
      mapkey(searchLeaderKey + onlyThisSiteKey + capitalAlias, ssw5);
      vmapkey(searchLeaderKey + onlyThisSiteKey + capitalAlias, ssw5);
    }
  }

  /** Remove a search engine added by {@link addSearchAlias}, along with its key mappings. */
  function removeSearchAlias(alias: string, options?: SearchAliasKeyOptions): void {
    const searchLeaderKey = options?.searchLeaderKey || "s";
    const onlyThisSiteKey = options?.onlyThisSiteKey || "o";
    if (!isInUIFrame()) {
      front.removeSearchAlias?.(alias);
    }
    unmap(searchLeaderKey + alias);
    unmap("o" + alias);
    vunmap(searchLeaderKey + alias);
    unmap(searchLeaderKey + onlyThisSiteKey + alias);
    vunmap(searchLeaderKey + onlyThisSiteKey + alias);
    const capitalAlias = alias.toUpperCase();
    if (capitalAlias !== alias) {
      unmap(searchLeaderKey + capitalAlias);
      vunmap(searchLeaderKey + capitalAlias);
      unmap(searchLeaderKey + onlyThisSiteKey + capitalAlias);
      vunmap(searchLeaderKey + onlyThisSiteKey + capitalAlias);
    }
  }

  /** Search the selected text, or the clipboard when nothing is selected. */
  function searchSelectedWith(searchUrl: string, options?: SearchSelectedWithOptions): void {
    const { onlyThisSite, interactive, alias } = options ?? {};
    let query = window.getSelection()!.toString();
    clipboard.read((response) => {
      query = query || response.data;
      if (onlyThisSite) {
        query = "site:" + window.location.hostname + " " + query;
      }
      if (interactive) {
        front.openOmnibar({ type: "SearchEngine", extra: alias, initialQuery: query });
      } else {
        tabOpenLink(constructSearchURL(searchUrl, encodeURIComponent(query)));
      }
    });
  }

  function setHintsCharacters(chars: string): void {
    hints.setCharacters(chars);
    if (front.setHintsCharacters) {
      front.setHintsCharacters(chars);
    }
  }

  initSKFunctionListener("api", {
    addSearchAlias,
    imap,
    map,
    lmap,
    vmap,
    unmap,
    unmapAllExcept,
    iunmap,
    vunmap,
    removeSearchAlias,
    searchSelectedWith,
    tabOpenLink,
    "clipboard:write": clipboard.write,
    "clipboard:read": () => {
      clipboard.read((resp) => {
        dispatchSKEvent("user", ["onClipboardRead", resp]);
      });
    },
    "hints:click": hints.click,
    "hints:create": hints.create,
    "hints:setCharacters": setHintsCharacters,
    "hints:setNumeric": hints.setNumeric,
    "hints:style": hints.style,
    "front:registerInlineQuery": registerInlineQuery,
    "front:openOmnibar": front.openOmnibar,
    "normal:feedkeys": normal.feedkeys,
    "normal:jumpVIMark": normal.jumpVIMark,
    "normal:passThrough": normal.passThrough,
    "normal:scroll": normal.scroll,
    "visual:style": visual.style,
    mapkey: (keys: string, options: MapOptions) => {
      mapkey(keys, userFunctionCaller(`normal:${keys}`, options), options);
    },
    imapkey: (keys: string, options: MapOptions) => {
      imapkey(keys, userFunctionCaller(`insert:${keys}`, options), options);
    },
    vmapkey: (keys: string, options: MapOptions) => {
      vmapkey(keys, userFunctionCaller(`visual:${keys}`, options), options);
    },
  });
  return {
    notify,
    addSearchAlias,
    cmap,
    cunmap,
    imap,
    imapkey,
    isElementPartiallyInViewport,
    getBrowserName: env.getBrowserName,
    getClickableElements,
    lmap,
    map,
    unmap,
    unmapAllExcept,
    iunmap,
    vunmap,
    mapkey,
    removeSearchAlias,
    searchSelectedWith,
    tabOpenLink,
    vmap,
    vmapkey,
    Clipboard: clipboard,
    Normal: {
      feedkeys: normal.feedkeys,
      jumpVIMark: normal.jumpVIMark,
      passThrough: normal.passThrough,
      scroll: normal.scroll,
    },
    Hints: {
      click: hints.click,
      create: hints.create,
      dispatchMouseClick: hints.dispatchMouseClick,
      style: hints.style,
      setNumeric: hints.setNumeric,
      setCharacters: setHintsCharacters,
    },
    Visual: {
      style: visual.style,
    },
    Front: {
      openOmnibar: front.openOmnibar,
      registerInlineQuery,
      showBanner,
      showPopup,
    },
  };
}

/**
 * The user-script / default-mapping API surface: key-mapping helpers, search-alias management, and
 * the `Clipboard`/`Normal`/`Hints`/`Visual`/`Front` namespaces.
 */
export type SurfingkeysApi = ReturnType<typeof createAPI>;

export default createAPI;
