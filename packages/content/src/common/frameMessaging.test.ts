import { describe, expect, it } from "vitest";

import { generateQuickGuid, getDocumentOrigin } from "./frameMessaging";

describe("generateQuickGuid", () => {
  it("produces a non-empty alphanumeric string that differs between calls", () => {
    const a = generateQuickGuid();
    const b = generateQuickGuid();
    expect(a).toMatch(/^[a-z0-9]+$/);
    expect(a).not.toBe(b);
  });
});

describe("getDocumentOrigin", () => {
  it("returns the window origin for a normal http(s) page", () => {
    expect(getDocumentOrigin()).toBe(window.location.origin);
  });

  it("replaces a file:// origin with '*'", () => {
    const realLocation = window.location;
    Object.defineProperty(window, "location", {
      value: { origin: "file://" },
      configurable: true,
    });
    expect(getDocumentOrigin()).toBe("*");
    Object.defineProperty(window, "location", { value: realLocation, configurable: true });
  });

  it("falls back to '*' when the origin is empty", () => {
    const realLocation = window.location;
    Object.defineProperty(window, "location", {
      value: { origin: "" },
      configurable: true,
    });
    expect(getDocumentOrigin()).toBe("*");
    Object.defineProperty(window, "location", { value: realLocation, configurable: true });
  });
});
