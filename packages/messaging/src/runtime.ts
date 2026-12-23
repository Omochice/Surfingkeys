import { chromeRuntimeError } from "@sk/common/result";
import { repeatCount } from "@sk/core/repeatCount";
import { reportError } from "@sk/core/report";

const actionsRepeatBackground = [
  "closeTab",
  "nextTab",
  "previousTab",
  "moveTab",
  "reloadTab",
  "setZoom",
  "closeTabLeft",
  "closeTabRight",
  "focusTabByIndex",
];

function buildPayload(
  action: string,
  args: Record<string, unknown> | null | undefined,
  needResponse: boolean,
): Record<string, unknown> {
  const a: Record<string, unknown> = args || {};
  a["action"] = action;
  if (actionsRepeatBackground.includes(action)) {
    // The background applies the repeats itself.
    // Leaving repeatCount above 1 would make the keymap repeat the whole action here as well.
    a["repeats"] = repeatCount.value;
    repeatCount.value = 1;
  }
  a["needResponse"] = needResponse;
  return a;
}

/** Calls the background `action` without waiting for a response. */
function notify(action: string, args?: Record<string, unknown>): void {
  const a = buildPayload(action, args, false);
  try {
    chrome.runtime.sendMessage(a);
  } catch (error) {
    // A send throws on every key press in a page whose extension was reloaded, so raising
    // the banner here would repeat it per key.
    console.warn(`[runtime exception] sendMessage:${action}: ${String(error)}`);
  }
}

/** Calls the background `action`; rejects with a ChromeRuntimeError if unreachable. */
function request<R = unknown>(action: string, args?: Record<string, unknown>): Promise<R> {
  const a = buildPayload(action, args, true);
  return new Promise<R>((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(a, (response: R) => {
        if (chrome.runtime.lastError) {
          reject(
            chromeRuntimeError(
              `sendMessage:${action}`,
              chrome.runtime.lastError.message ?? "unknown error",
            ),
          );
          return;
        }
        resolve(response);
      });
    } catch (error) {
      // A throw inside the executor rejects with the raw value, which would hand
      // the caller's rejection handler something reportError cannot format.
      reject(chromeRuntimeError(`sendMessage:${action}`, error));
    }
  });
}

type MessageHandler = (
  // eslint-disable-next-line typescript/no-explicit-any -- handlers declare their own message type, which an `unknown` parameter would reject
  msg: any,
  sender: unknown,
  sendResponse: (response?: unknown) => void,
) => void;

const handlers: Record<string, MessageHandler> = {};

const getTopURLPromise = new Promise<string>((resolve) => {
  if (window === top) {
    resolve(window.location.href);
  } else {
    request<{ url: string }>("getTopURL").then((response) => {
      resolve(response.url);
    }, reportError);
  }
});

chrome.runtime.onMessage.addListener((msg, sender, response) => {
  handlers[msg.subject]?.(msg, sender, response);
});

const runtime = {
  on(message: string, cb: MessageHandler): void {
    handlers[message] = cb;
  },
  postTopMessage(msg: unknown): void {
    getTopURLPromise.then((topUrl) => {
      if (window === top) {
        // Firefox use "resource://pdf.js" as window.origin for pdf viewer
        topUrl = window.location.origin;
      }
      if (topUrl === "null" || new URL(topUrl).origin === "file://") {
        topUrl = "*";
      }
      top!.postMessage(msg, topUrl);
    });
  },
};

export { notify, request, runtime };
