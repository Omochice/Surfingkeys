import { isInUIFrame } from "@sk/adapter/platform-utils";
import createAPI from "@sk/core/api";
import { applyDefaultMappings, registerDefaultExtras } from "@sk/core/applyDefaultMappings";
import type { StoredSettings } from "@sk/core/conf";
import createDefaultMappings from "@sk/core/default";
import { dispatchSKEvent } from "@sk/core/events";
import {
  beginBufferingKeyEvents,
  checkEventListener,
  initModeHub,
  releaseBufferedKeyEvents,
} from "@sk/core/mode";
import createModeGraph, { type ModeContext } from "@sk/core/modeGraph";
import createNormal from "@sk/core/normal";
import startScrollNodeObserver from "@sk/core/observer";
import { reportError } from "@sk/core/report";
import { generateQuickGuid, getRealEdit, showBanner } from "@sk/core/utils";
import { request, runtime } from "@sk/messaging/runtime";

import { createEngineEnv } from "./common/createEngineEnv";
import { hasLayoutOffsets } from "./common/dom";
import createFront from "./front";
import { applySettings } from "./settingsApplication";

// The injected browser adapter (createFront / plugin hook) is untyped JS.
type BrowserAdapter = {
  plugin?: (ctx: { front: unknown }) => void;
  getBackFocusFromFrontend?: () => void;
  focusFrontend?: (iframe: HTMLIFrameElement) => void;
};

let adapter: BrowserAdapter = {};

const engineEnv = createEngineEnv();

type Api = ReturnType<typeof createAPI>;
type Normal = ReturnType<typeof createNormal>;
type Front = ReturnType<typeof createFront>;
type Modes = { normal: Normal; front: Front; api: Api };

const userConfPromise = new Promise<typeof runtime.conf>((resolve) => {
  document.addEventListener(
    "surfingkeys:userSettingsApplied",
    () => {
      resolve(runtime.conf);
    },
    { once: true },
  );
});

function initModules(): Modes {
  const { clipboard, insert, normal, hints, visual } = createModeGraph(engineEnv);
  // Dormant until an "observer" event turns it on, so its setup order relative
  // to hints/visual does not matter.
  startScrollNodeObserver(normal);
  const front = createFront({ insert, normal, visual, browser: adapter });

  const ctx: ModeContext = { clipboard, insert, normal, hints, visual, front };
  const api = createAPI(ctx, engineEnv);
  applyDefaultMappings(api, createDefaultMappings(ctx, engineEnv, api.searchSelectedWith));
  registerDefaultExtras(api);
  if (typeof adapter.plugin === "function") {
    adapter.plugin({ front });
  }

  // Whichever side came up first drives the other: an announcement made before this frame booted
  // is gone, which the unconditional request covers, and a request made before the user script
  // finished loading is gone, which its announcement covers.
  function requestUserScript(): void {
    document.addEventListener(
      "surfingkeys:userScriptReady",
      () => {
        dispatchSKEvent("user", ["runUserScript"]);
      },
      { once: true },
    );
    dispatchSKEvent("user", ["runUserScript"]);
  }

  dispatchSKEvent("defaultSettingsLoaded", { normal, api });
  request<{ settings: StoredSettings }>("getSettings").then(
    (response) => {
      const settings = response.settings;
      applySettings(api, normal, settings);
      const disabledSearchAliases = settings.disabledSearchAliases;
      const getUsage = front.getUsage;
      const frontCommand = front.command;
      dispatchSKEvent("userSettingsLoaded", {
        settings: settings,
        disabledSearchAliases,
        getUsage,
        frontCommand,
      });
      // Requested after the stored settings are applied; a snippet that ran before them would
      // have its own conf values overwritten by the stored ones.
      requestUserScript();
    },
    (error) => {
      // The settings fetch failed, so userSettingsApplied will never fire; release the buffered
      // keys anyway so input is not held forever. The snippet is still worth applying: it is the
      // user's mappings, and only the stored settings are missing.
      releaseBufferedKeyEvents();
      requestUserScript();
      reportError(error);
    },
  );
  return {
    normal,
    front,
    api,
  };
}

function initContent(modes: Modes): void {
  window.frameId = generateQuickGuid();
  runtime.on("settingsUpdated", (response) => {
    const settings = response.settings;
    applySettings(modes.api, modes.normal, settings);
  });

  if (
    runtime.conf.stealFocusOnLoad &&
    !isInUIFrame() &&
    document.body &&
    document.body.childElementCount > 1
  ) {
    const elm = getRealEdit();
    elm && elm.blur();
  }
}

window.getFrameId = function () {
  if (
    !window.frameId &&
    window.innerWidth > 16 &&
    window.innerHeight > 16 &&
    document.body &&
    document.body.childElementCount > 0 &&
    !runtime.conf.ignoredFrameHosts.includes(window.origin) &&
    (!window.frameElement ||
      (Number.parseInt("0" + getComputedStyle(window.frameElement).zIndex) >= 0 &&
        hasLayoutOffsets(window.frameElement) &&
        window.frameElement.offsetWidth > 16 &&
        window.frameElement.offsetHeight > 16))
  ) {
    // Focus can boot an iframe before any key is pressed.
    beginBufferingKeyEvents();
    initContent(initModules());
  }
  return window.frameId;
};
initModeHub(
  engineEnv,
  window === top
    ? undefined
    : () => {
        window.addEventListener(
          "focus",
          () => {
            window.getFrameId();
          },
          { once: true },
        );
      },
);

function start(injectedAdapter?: BrowserAdapter): void {
  adapter = injectedAdapter || {};
  if (window === top) {
    // Start as the fetch begins so the safety timeout is measured from here, not page load.
    beginBufferingKeyEvents();
    new Promise<Modes>((r) => {
      r(initModules());
    }).then((modes) => {
      initContent(modes);
      runtime.on("titleChanged", () => {
        checkEventListener(() => {
          modes.front.detach();
          modes = initModules();
          initContent(modes);
          modes.front.attach();
        });
      });
      runtime.on("tabActivated", () => {
        modes.front.attach();
      });
      runtime.on("tabDeactivated", () => {
        modes.front.detach();
      });
      runtime.on("setScrollPos", (msg) => {
        setTimeout(() => {
          document.scrollingElement!.scrollLeft = msg.scrollLeft;
          document.scrollingElement!.scrollTop = msg.scrollTop;
        }, 1000);
      });
      runtime.on("showBanner", (msg) => {
        showBanner(msg.message, 3000);
      });
      document.addEventListener("surfingkeys:ensureFrontEnd", () => {
        modes.front.attach();
      });

      request<{ index: number }>("tabURLAccessed", {
        title: document.title,
        url: window.location.href,
      }).then(async (resp) => {
        if (resp.index > 0) {
          let myTabIndex = resp.index;
          let showTabIndexInTitle: (() => void) | undefined;
          runtime.on("tabIndexChange", (msg) => {
            if (msg.index !== myTabIndex) {
              myTabIndex = msg.index;
              showTabIndexInTitle?.();
            }
          });

          if (document.querySelector("title") == null && document.readyState === "loading") {
            // Creating the element right away would hide the title the parser has yet to reach.
            await new Promise((resolve) => {
              document.addEventListener("DOMContentLoaded", resolve, { once: true });
            });
          }
          const titleElement = document.querySelector("title");
          if (titleElement == null) {
            return;
          }

          showTabIndexInTitle = () => {
            skipObserver = true;
            userConfPromise.then((conf) => {
              document.title = myTabIndex + conf.tabIndicesSeparator + originalTitle;
            });
          };

          let skipObserver = false;
          let originalTitle = document.title;

          new MutationObserver(() => {
            if (skipObserver) {
              skipObserver = false;
            } else {
              originalTitle = document.title;
              showTabIndexInTitle?.();
            }
          }).observe(titleElement, { childList: true });

          showTabIndexInTitle();
        }
      }, reportError);
    });
  } else {
    document.addEventListener(
      "surfingkeys:iframeBoot",
      () => {
        // A focus-triggered getFrameId() may have already booted this frame; don't init twice.
        if (window.frameId) {
          return;
        }
        // Must start synchronously so the keydown that dispatched this event falls through to the buffer.
        beginBufferingKeyEvents();
        initContent(initModules());
      },
      { once: true },
    );
  }
}

export { start };
