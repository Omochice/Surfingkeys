import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Message = { action: string } & Record<string, unknown>;

// @types/chrome types sendMessage as a promise-returning overload set, which the
// stub below cannot satisfy, so the runtime is reached through a loosened view.
const runtimeStub = chrome.runtime as unknown as {
  getManifest: () => { version: string };
  sendMessage: (msg: Message, cb?: (response: unknown) => void) => void;
};

const original = { ...runtimeStub };
const originalUserAgent = navigator.userAgent;

const setUserAgent = (value: string) => {
  Object.defineProperty(navigator, "userAgent", { value, configurable: true });
};

let blocklist: Record<string, unknown>;
let sent: Message[];

function getElement(id: string): HTMLElement {
  return document.getElementById(id)!;
}

function sentIconStatuses(): unknown[] {
  return sent.filter((msg) => msg.action === "setSurfingkeysIcon").map((msg) => msg["status"]);
}

async function openPopup(): Promise<void> {
  vi.resetModules();
  await import("./popup");
}

beforeEach(() => {
  blocklist = {};
  sent = [];
  runtimeStub.getManifest = () => ({ version: "1.2.3" });
  runtimeStub.sendMessage = (msg, cb) => {
    sent.push(msg);
    if (msg.action === "getSettings") {
      cb?.({ settings: { blocklist } });
    } else if (msg.action === "toggleBlocklist") {
      blocklist = Object.hasOwn(blocklist, ".*") ? {} : { ".*": 1 };
      cb?.({ blocklist });
    }
  };
  document.body.innerHTML = `<a id="disableAll" href="#"></a><a id="reportIssue" href="#"></a>`;
});

afterEach(() => {
  Object.assign(runtimeStub, original);
  setUserAgent(originalUserAgent);
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("popup status", () => {
  it("offers to disable Surfingkeys and sends the enabled icon status when it is enabled", async () => {
    await openPopup();

    await vi.waitFor(() => expect(sentIconStatuses()).toEqual(["enabled"]));
    expect(getElement("disableAll").textContent).toBe("Disable Surfingkeys 1.2.3");
    expect(sent[0]).toMatchObject({ action: "getSettings", key: "blocklist", needResponse: true });
  });

  it("offers to enable Surfingkeys and sends the disabled icon status when it is disabled", async () => {
    blocklist = { ".*": 1 };

    await openPopup();

    await vi.waitFor(() => expect(sentIconStatuses()).toEqual(["disabled"]));
    expect(getElement("disableAll").textContent).toBe("Enable Surfingkeys 1.2.3");
  });

  it("stays enabled when only single sites are blocked", async () => {
    blocklist = { "https://example.com": 1 };

    await openPopup();

    await vi.waitFor(() => expect(sentIconStatuses()).toEqual(["enabled"]));
    expect(getElement("disableAll").textContent).toBe("Disable Surfingkeys 1.2.3");
  });

  it("toggles the blocklist for every site on each click and follows the response", async () => {
    await openPopup();
    await vi.waitFor(() => expect(sentIconStatuses()).toEqual(["enabled"]));

    getElement("disableAll").click();
    await vi.waitFor(() => expect(sentIconStatuses()).toEqual(["enabled", "disabled"]));
    expect(getElement("disableAll").textContent).toBe("Enable Surfingkeys 1.2.3");

    getElement("disableAll").click();
    await vi.waitFor(() => expect(sentIconStatuses()).toEqual(["enabled", "disabled", "enabled"]));
    expect(getElement("disableAll").textContent).toBe("Disable Surfingkeys 1.2.3");

    const toggles = sent.filter((msg) => msg.action === "toggleBlocklist");
    expect(toggles).toEqual([
      { action: "toggleBlocklist", domain: ".*", needResponse: true },
      { action: "toggleBlocklist", domain: ".*", needResponse: true },
    ]);
  });
});

describe("popup issue link", () => {
  it("closes the popup and opens a prefilled issue with the version and the browser", async () => {
    setUserAgent("Test/1.0 (X; Y)");
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await openPopup();

    getElement("reportIssue").click();

    expect(close).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
    expect(new URL(String(open.mock.lastCall?.[0])).search).toBe(
      "?title=&body=%23%23+Error+details%0A%0A%0A%0ASurfingKeys%3A+1.2.3%0A%0ABrowser%3A+Test%2F1.0%20(X%3B%20Y)%0A%0AURL%3A+%3CThe_URL_Where_You_Find_The_Issue%3E%0A%0A%23%23+Context%0A%0A%2A%2APlease+replace+this+with+a+description+of+how+you+were+using+SurfingKeys.%2A%2A",
    );
  });
});
