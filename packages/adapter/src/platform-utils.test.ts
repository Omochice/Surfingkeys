import { afterEach, describe, expect, it, vi } from "vitest";

import { attachFaviconToImgSrc, reportIssue } from "./platform-utils";

describe("attachFaviconToImgSrc", () => {
  const original = window.navigator.userAgent;
  const setUserAgent = (value: string) => {
    Object.defineProperty(window.navigator, "userAgent", { value, configurable: true });
  };
  afterEach(() => setUserAgent(original));

  it("uses the chrome favicon endpoint on Chrome", () => {
    setUserAgent("Chrome/120.0");
    const img = document.createElement("img");
    attachFaviconToImgSrc({ url: "https://example.com/p" }, img);
    expect(img.getAttribute("src")).toBe(
      "/_favicon/?pageUrl=" + encodeURIComponent("https://example.com/p"),
    );
  });

  it("uses the tab favIconUrl on Firefox", () => {
    setUserAgent("Firefox/120.0");
    const img = document.createElement("img");
    attachFaviconToImgSrc(
      { url: "https://example.com/p", favIconUrl: "https://example.com/f.ico" },
      img,
    );
    expect(img.getAttribute("src")).toBe("https://example.com/f.ico");
  });

  it("sets src to empty string when favIconUrl is absent on Firefox", () => {
    setUserAgent("Firefox/120.0");
    const img = document.createElement("img");
    attachFaviconToImgSrc({ url: "https://example.com/" }, img);
    expect(img.getAttribute("src")).toBe("");
  });
});

describe("reportIssue", () => {
  const originalUserAgent = window.navigator.userAgent;
  const onFront = vi.fn<(action: string, html: string) => void>();
  const listener = (event: Event) => {
    const [action, html] = (event as CustomEvent<[string, string]>).detail;
    onFront(action, html);
  };
  const setUserAgent = (value: string) => {
    Object.defineProperty(window.navigator, "userAgent", { value, configurable: true });
  };
  afterEach(() => {
    document.removeEventListener("surfingkeys:front", listener);
    onFront.mockReset();
    setUserAgent(originalUserAgent);
  });

  it("shows a link to an issue prefilled with the error, the version, the browser and the page", () => {
    setUserAgent("Test/1.0 (X; Y)");
    document.addEventListener("surfingkeys:front", listener);

    reportIssue("Broken & sad", 'say "hi"');

    expect(onFront).toHaveBeenCalledExactlyOnceWith("showPopup", expect.any(String));
    const html = onFront.mock.lastCall?.[1] ?? "";
    const link = new DOMParser().parseFromString(html, "text/html").querySelector("a");
    expect(link?.getAttribute("href")).toBe(
      `https://github.com/brookhong/Surfingkeys/issues/new?title=Broken%20%26%20sad&body=%23%23+Error+details%0A%0Asay%20%22hi%22%0A%0ASurfingKeys%3A+0.0.0%0A%0ABrowser%3A+Test%2F1.0%20(X%3B%20Y)%0A%0AURL%3A+${encodeURIComponent(window.location.href)}%0A%0A%23%23+Context%0A%0A%2A%2APlease+replace+this+with+a+description+of+how+you+were+using+SurfingKeys.%2A%2A`,
    );
  });
});
