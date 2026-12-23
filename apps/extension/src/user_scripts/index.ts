import { Result } from "@praha/byethrow";
import { getBrowserName } from "@sk/adapter/browserName";
import { userCodeError } from "@sk/common/result";
import { dispatchSKEvent } from "@sk/core/events";
import {
  applyUserSettings,
  getClickableElements,
  initSKFunctionListener,
  isElementPartiallyInViewport,
  showBanner,
  showPopup,
} from "@sk/core/utils";
import { httpRequest, toUrls } from "@sk/messaging/messagingActions";
import { notify, request } from "@sk/messaging/runtime";

import type {
  DomainOptions,
  InlineQuery,
  MapkeyOptions,
  RemapInModeOptions,
  RemapOptions,
  SearchAliasOptions,
  SearchAliasKeyOptions,
  SearchSelectedWithOptions,
  UserScriptApi,
  UserScriptSettings,
} from "./types/api";

let EXTENSION_ROOT_URL = "";
function isInUIFrame() {
  return (
    !document.location.href.startsWith("chrome://") &&
    document.location.href.indexOf(EXTENSION_ROOT_URL) === 0
  );
}

function isDomainApplicable(domain?: RegExp) {
  return !domain || domain.test(document.location.href) || domain.test(window.origin);
}

function cmap(newKeystroke: string, oldKeystroke: string, options?: DomainOptions) {
  if (isDomainApplicable(options?.domain)) {
    dispatchSKEvent("front", ["addMapkey", "Omnibar", newKeystroke, oldKeystroke]);
  }
}

function cunmap(keystroke: string, options?: DomainOptions) {
  if (isDomainApplicable(options?.domain)) {
    dispatchSKEvent("front", ["removeMapkey", "Omnibar", keystroke]);
  }
}

const userDefinedFunctions: Record<string, (...args: unknown[]) => void> = {};
// eslint-disable-next-line typescript/no-explicit-any -- user keypress handler of arbitrary signature
function mapkey(keys: string, jscode: any, options?: MapkeyOptions) {
  if (!options || isDomainApplicable(options.domain)) {
    const opt = options || {};
    userDefinedFunctions[`normal:${keys}`] = jscode;
    opt.codeHasParameter = jscode.length;
    dispatchSKEvent("api", ["mapkey", keys, opt]);
  }
}
function imapkey(
  keys: string,
  // eslint-disable-next-line typescript/no-explicit-any -- user keypress handler of arbitrary signature
  jscode: any,
  options?: MapkeyOptions,
) {
  if (!options || isDomainApplicable(options.domain)) {
    userDefinedFunctions[`insert:${keys}`] = jscode;
    dispatchSKEvent("api", ["imapkey", keys, { ...options, codeHasParameter: jscode.length }]);
  }
}
function vmapkey(
  keys: string,
  // eslint-disable-next-line typescript/no-explicit-any -- user keypress handler of arbitrary signature
  jscode: any,
  options?: MapkeyOptions,
) {
  if (!options || isDomainApplicable(options.domain)) {
    userDefinedFunctions[`visual:${keys}`] = jscode;
    dispatchSKEvent("api", ["vmapkey", keys, { ...options, codeHasParameter: jscode.length }]);
  }
}

const userDefinedCommands: Record<string, (...args: unknown[]) => void> = {};
function addCommand(
  name: string,
  // eslint-disable-next-line typescript/no-explicit-any -- user command callback of arbitrary signature
  action: (...args: any[]) => void,
  options?: { description?: string },
) {
  userDefinedCommands[name] = action;
  dispatchSKEvent("front", ["addCommand", name, options?.description ?? ""]);
}

function map(newKeystroke: string, oldKeystroke: string, options?: RemapOptions) {
  dispatchSKEvent("api", ["map", newKeystroke, oldKeystroke, options]);
}
function imap(newKeystroke: string, oldKeystroke: string, options?: RemapInModeOptions) {
  dispatchSKEvent("api", ["imap", newKeystroke, oldKeystroke, options]);
}
function lmap(newKeystroke: string, oldKeystroke: string, options?: DomainOptions) {
  dispatchSKEvent("api", ["lmap", newKeystroke, oldKeystroke, options]);
}
function vmap(newKeystroke: string, oldKeystroke: string, options?: RemapInModeOptions) {
  dispatchSKEvent("api", ["vmap", newKeystroke, oldKeystroke, options]);
}

const functionsToListSuggestions: Record<string, (response: unknown, request: unknown) => unknown> =
  {};

let inlineQuery: InlineQuery | undefined;
let hintsFunction: ((element: HTMLElement, shiftKey: boolean) => void) | undefined;
let onClipboardReadFn: (resp: unknown) => void;
let userScriptTask: () => void = () => {};
let hintsCreationResolve: ((found: number) => void) | null;
initSKFunctionListener(
  "user",
  {
    callUserFunction: (keys: string, para: unknown) => {
      if (Object.hasOwn(userDefinedFunctions, keys)) {
        const fn = userDefinedFunctions[keys];
        if (fn) {
          fn(para);
        }
      }
    },
    executeUserCommand: (name: string, args: unknown[]) => {
      if (Object.hasOwn(userDefinedCommands, name)) {
        const cmd = userDefinedCommands[name];
        if (cmd) {
          cmd(...args);
        }
      }
    },
    getSearchSuggestions: async (message: {
      url: string;
      response: unknown;
      request: unknown;
      callbackId: string;
    }) => {
      const { url, response, request, callbackId } = message;
      if (Object.hasOwn(functionsToListSuggestions, url)) {
        const fn = functionsToListSuggestions[url];
        if (!fn) return;
        const r = await Result.try({
          try: () => fn(response, request),
          catch: (cause) => userCodeError("callback", cause),
        });
        if (Result.isSuccess(r)) {
          dispatchSKEvent("front", [callbackId, r.value]);
        } else {
          // This bundle runs in the page's MAIN world, where no extension API is reachable, so the
          // storage-gated logger cannot be used here.
          console.error("Search suggestion callback error:", r.error.cause);
          dispatchSKEvent("front", [callbackId, []]);
        }
      }
    },
    performInlineQuery: (query: string, callbackId: string) => {
      const iq = inlineQuery;
      if (!iq) {
        return;
      }
      const url = typeof iq.url === "function" ? iq.url(query) : iq.url + query;
      httpRequest(
        {
          url,
          headers: iq.headers,
        },
        (res: { error?: unknown }) => {
          if (res.error) {
            dispatchSKEvent("front", [callbackId, `${res.error} on ${url}`]);
          } else {
            dispatchSKEvent("front", [callbackId, iq.parseResult(res)]);
          }
        },
      );
    },
    runUserScript: () => {
      userScriptTask();
    },
    onClipboardRead: (resp: unknown) => {
      onClipboardReadFn(resp);
    },
    onHintClicked: (shiftKey: boolean, element: HTMLElement) => {
      if (typeof hintsFunction === "function") {
        hintsFunction(element, shiftKey);
      }
    },
    onHintCreated: (found: number) => {
      if (hintsCreationResolve) {
        hintsCreationResolve(found);
        hintsCreationResolve = null;
      }
    },
  },
  true,
);

function addSearchAlias(alias: string, searchUrl: string, options?: SearchAliasOptions) {
  if (![...alias].every((c) => c.charCodeAt(0) <= 0x7f)) {
    throw `Invalid alias ${alias}, which must be ASCII characters.`;
  }
  const { parseSuggestion, ...rest } = options ?? {};
  if (rest.suggestionUrl != null && parseSuggestion != null) {
    functionsToListSuggestions[rest.suggestionUrl] = parseSuggestion;
  }
  dispatchSKEvent("api", [
    "addSearchAlias",
    alias,
    searchUrl,
    { ...rest, parseSuggestion: "user" },
  ]);
}

function createCssSelectorForElements(cssSelector: string, elements: unknown): number {
  let list: HTMLElement[] = [];
  if (elements instanceof HTMLElement) {
    list = [elements];
  } else if (
    Array.isArray(elements) ||
    elements instanceof NodeList ||
    elements instanceof HTMLCollection
  ) {
    list = Array.from(elements).filter((m): m is HTMLElement => m instanceof HTMLElement);
  }
  list.forEach((m) => {
    m.classList.add(cssSelector);
  });
  return list.length;
}

const api = {
  notify,
  request,
  addSearchAlias,
  addCommand,
  cmap,
  cunmap,
  imap,
  imapkey,
  isElementPartiallyInViewport,
  getBrowserName,
  getClickableElements,
  lmap,
  vmap,
  vmapkey,
  map,
  mapkey,
  unmap: (keystroke: string, options?: DomainOptions) => {
    dispatchSKEvent("api", ["unmap", keystroke, options]);
  },
  iunmap: (keystroke: string, options?: DomainOptions) => {
    dispatchSKEvent("api", ["iunmap", keystroke, options]);
  },
  vunmap: (keystroke: string, options?: DomainOptions) => {
    dispatchSKEvent("api", ["vunmap", keystroke, options]);
  },
  unmapAllExcept: (keystrokes: string[], options?: DomainOptions) => {
    dispatchSKEvent("api", ["unmapAllExcept", keystrokes, options]);
  },
  removeSearchAlias: (alias: string, options?: SearchAliasKeyOptions) => {
    dispatchSKEvent("api", ["removeSearchAlias", alias, options]);
  },
  searchSelectedWith: (searchUrl: string, options?: SearchSelectedWithOptions) => {
    dispatchSKEvent("api", ["searchSelectedWith", searchUrl, options]);
  },
  // Opening the links from here would send the confirmation dialog a callback, which cannot be
  // cloned into the content script's world, so neither the dialog nor the links would appear.
  tabOpenLink: (str: string | string[] | NodeList, simultaneousness?: number) => {
    dispatchSKEvent("api", ["tabOpenLink", toUrls(str), simultaneousness]);
  },
  Clipboard: {
    write: (text: string) => {
      dispatchSKEvent("api", ["clipboard:write", text]);
    },
    read: (cb: (resp: unknown) => void) => {
      onClipboardReadFn = cb;
      dispatchSKEvent("api", ["clipboard:read"]);
    },
  },
  Hints: {
    click: (links: unknown, force?: boolean) => {
      let selector: unknown = links;
      if (typeof links !== "string") {
        const hintsClicking = "surfingkeys--hints--clicking";
        if (createCssSelectorForElements(hintsClicking, links) === 0) {
          return;
        }
        selector = `.${hintsClicking}`;
      }
      dispatchSKEvent("api", ["hints:click", selector, force]);
    },
    create: (
      cssSelector: unknown,
      onHintKey: (element: HTMLElement, shiftKey: boolean) => void,
      attrs?: Record<string, unknown>,
    ) => {
      let selector: unknown = cssSelector;
      if (typeof cssSelector !== "string") {
        const hintsCreating = "surfingkeys--hints--creating";
        if (createCssSelectorForElements(hintsCreating, cssSelector) === 0) {
          return false;
        }
        selector = `.${hintsCreating}`;
      }
      hintsFunction = onHintKey;
      const promise = new Promise<number>((resolve) => {
        hintsCreationResolve = resolve;
      });
      dispatchSKEvent("api", ["hints:create", selector, "user", attrs]);
      return promise;
    },
    dispatchMouseClick: (element: HTMLElement) => {
      dispatchSKEvent("hints", ["dispatchMouseClick"], element);
    },
    style: (css: string, mode?: string) => {
      dispatchSKEvent("api", ["hints:style", css, mode]);
    },
    setCharacters: (chars: string) => {
      dispatchSKEvent("api", ["hints:setCharacters", chars]);
    },
    setNumeric: () => {
      dispatchSKEvent("api", ["hints:setNumeric"]);
    },
  },
  Normal: {
    feedkeys: (keys: string) => {
      dispatchSKEvent("api", ["normal:feedkeys", keys]);
    },
    jumpVIMark: (mark: string) => {
      dispatchSKEvent("api", ["normal:jumpVIMark", mark]);
    },
    passThrough: (timeout?: number) => {
      dispatchSKEvent("api", ["normal:passThrough", timeout]);
    },
    scroll: (type: string) => {
      dispatchSKEvent("api", ["normal:scroll", type]);
    },
  },
  Visual: {
    style: (element: string, style: string) => {
      dispatchSKEvent("api", ["visual:style", element, style]);
    },
  },
  Front: {
    registerInlineQuery: (args: InlineQuery) => {
      inlineQuery = args;
      dispatchSKEvent("api", ["front:registerInlineQuery"]);
    },
    openOmnibar: (args: Record<string, unknown>) => {
      dispatchSKEvent("api", ["front:openOmnibar", args]);
    },
    showBanner,
    showPopup,
  },
} satisfies UserScriptApi;

const initUserScripts = (
  extensionRootUrl: string,
  uf: (api: UserScriptApi, settings: UserScriptSettings) => void,
) => {
  EXTENSION_ROOT_URL = extensionRootUrl;
  if (isInUIFrame()) return;
  userScriptTask = () => {
    const settings: UserScriptSettings = {};
    const r = Result.try({
      try: (): void => {
        uf(api, settings);
      },
      catch: (cause) => userCodeError("snippet", cause),
    });
    applyUserSettings(
      {
        settings,
        error: Result.isFailure(r) ? String(r.error.cause) : "",
      },
      // Same MAIN-world constraint as above. applyUserSettings only emits errors, hence the fixed
      // console method.
      (_level, ...args) => {
        console.error(...args);
      },
    );
  };
  // A snippet's api calls only reach listeners the content script installs, so it decides when the
  // snippet runs.
  dispatchSKEvent("userScriptReady");
};

export default initUserScripts;
