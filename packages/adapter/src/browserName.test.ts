import { afterEach, describe, expect, it } from "vitest";

import { getBrowserName } from "./browserName";

describe("getBrowserName", () => {
  const original = window.navigator.userAgent;
  const setUserAgent = (value: string) => {
    Object.defineProperty(window.navigator, "userAgent", { value, configurable: true });
  };
  afterEach(() => setUserAgent(original));

  it("detects Chrome", () => {
    setUserAgent("Mozilla/5.0 (X11) Chrome/120.0");
    expect(getBrowserName()).toBe("Chrome");
  });

  it("detects Firefox", () => {
    setUserAgent("Mozilla/5.0 (X11; rv:120.0) Gecko/20100101 Firefox/120.0");
    expect(getBrowserName()).toBe("Firefox");
  });

  it("falls back to Chrome for an unknown agent", () => {
    setUserAgent("SomeOtherBrowser/1.0");
    expect(getBrowserName()).toBe("Chrome");
  });
});
