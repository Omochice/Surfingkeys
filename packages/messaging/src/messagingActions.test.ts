import { afterEach, describe, expect, it, vi } from "vitest";

import { tabOpenLink } from "./messagingActions";

function captureFrontEvents(run: () => void): unknown[] {
  const details: unknown[] = [];
  const handler = (e: Event) => details.push((e as CustomEvent).detail);
  document.addEventListener("surfingkeys:front", handler);
  run();
  document.removeEventListener("surfingkeys:front", handler);
  return details;
}

describe("tabOpenLink", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens each newline-separated URL via notify openLink when under the limit", () => {
    const sendMessage = vi
      .spyOn(chrome.runtime, "sendMessage")
      .mockImplementation((() => {}) as any);
    tabOpenLink("https://a.com\nhttps://b.com");
    const openLinkUrls = sendMessage.mock.calls
      .map((c: any[]) => c[0])
      .filter((m: any) => m.action === "openLink")
      .map((m: any) => m.url);
    expect(openLinkUrls).toEqual(["https://a.com", "https://b.com"]);
  });

  it("accepts an array of URLs directly (Array constructor arm)", () => {
    const sendMessage = vi
      .spyOn(chrome.runtime, "sendMessage")
      .mockImplementation((() => {}) as any);
    tabOpenLink(["https://x.com", "https://y.com"]);
    const openLinkUrls = sendMessage.mock.calls
      .map((c: any[]) => c[0])
      .filter((m: any) => m.action === "openLink")
      .map((m: any) => m.url);
    expect(openLinkUrls).toEqual(["https://x.com", "https://y.com"]);
  });

  it("opens only the anchors of a NodeList", () => {
    const sendMessage = vi
      .spyOn(chrome.runtime, "sendMessage")
      .mockImplementation((() => {}) as any);
    const container = document.createElement("div");
    container.innerHTML =
      '<a href="https://a.test/"></a><span>text</span><a href="https://b.test/"></a>';

    tabOpenLink(container.childNodes);

    expect(sendMessage.mock.calls.map(([message]: any[]) => message.url)).toEqual([
      "https://a.test/",
      "https://b.test/",
    ]);
  });

  it("asks before exceeding the limit, then opens the first links and queues the rest", () => {
    const sendMessage = vi
      .spyOn(chrome.runtime, "sendMessage")
      .mockImplementation((() => {}) as any);

    const [dialog] = captureFrontEvents(() => {
      tabOpenLink("https://a\nhttps://b\nhttps://c", 2);
    }) as [string, string, () => void][];

    expect(dialog).toEqual([
      "showDialog",
      expect.stringContaining("3 links"),
      expect.any(Function),
    ]);
    expect(sendMessage).not.toHaveBeenCalled();

    dialog?.[2]();

    expect(sendMessage.mock.calls.map(([message]: any[]) => message)).toEqual([
      { action: "openLink", tab: { tabbed: true }, url: "https://a", needResponse: false },
      { action: "openLink", tab: { tabbed: true }, url: "https://b", needResponse: false },
      { action: "queueURLs", urls: ["https://c"], needResponse: false },
    ]);
  });
});
