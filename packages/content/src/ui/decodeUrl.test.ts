import { Result } from "@praha/byethrow";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { tryDecodeURI, tryDecodeURIComponent } from "./decodeUrl";

// Percent-escape fragments that decodeURI rejects, plus surrogate halves, so the generated strings
// hit the throwing paths far more often than an unconstrained string arbitrary would.
const hostileUriString = fc
  .array(
    fc.oneof(
      fc.constantFrom("%", "%E0%A4%A", "%FF", "\uD800", "\uDC00", "#", "?", "/", " ", "+"),
      fc.string({ unit: "grapheme-ascii", maxLength: 4 }),
    ),
    { maxLength: 12 },
  )
  .map((parts) => parts.join(""));

describe("tryDecodeURI", () => {
  it("decodes a valid percent-encoded URI", () => {
    const result = tryDecodeURI("a%20b");
    expect(Result.isSuccess(result)).toBe(true);
    if (Result.isSuccess(result)) {
      expect(result.value).toBe("a b");
    }
  });

  it("fails on a malformed sequence", () => {
    const result = tryDecodeURI("%E0%A4%A");
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.error.kind).toBe("decode");
    }
  });

  it("returns a Result instead of throwing for any input", () => {
    fc.assert(
      fc.property(hostileUriString, (url) => {
        const result = tryDecodeURI(url);
        if (Result.isSuccess(result)) {
          expect(typeof result.value).toBe("string");
        } else {
          expect(result.error.input).toBe(url);
        }
      }),
    );
  });

  it("round-trips any string that encodeURI accepts", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme" }), (text) => {
        const result = tryDecodeURI(encodeURI(text));
        expect(Result.isSuccess(result)).toBe(true);
        if (Result.isSuccess(result)) {
          expect(result.value).toBe(text);
        }
      }),
    );
  });
});

describe("tryDecodeURIComponent", () => {
  it("decodes a valid percent-encoded component", () => {
    const result = tryDecodeURIComponent("a%2Fb");
    expect(Result.isSuccess(result)).toBe(true);
    if (Result.isSuccess(result)) {
      expect(result.value).toBe("a/b");
    }
  });

  it("fails on a malformed sequence", () => {
    const result = tryDecodeURIComponent("%");
    expect(Result.isFailure(result)).toBe(true);
  });

  it("returns a Result instead of throwing for any input", () => {
    fc.assert(
      fc.property(hostileUriString, (url) => {
        const result = tryDecodeURIComponent(url);
        if (Result.isSuccess(result)) {
          expect(typeof result.value).toBe("string");
        } else {
          expect(result.error.input).toBe(url);
        }
      }),
    );
  });

  it("round-trips any string that encodeURIComponent accepts", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme" }), (text) => {
        const result = tryDecodeURIComponent(encodeURIComponent(text));
        expect(Result.isSuccess(result)).toBe(true);
        if (Result.isSuccess(result)) {
          expect(result.value).toBe(text);
        }
      }),
    );
  });
});
