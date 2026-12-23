import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { getNearestWord } from "./wordUnderCursor";

describe("getNearestWord", () => {
  it("returns the whole word containing an interior offset", () => {
    const [start, length] = getNearestWord("hello world", 7);
    expect("hello world".slice(start, start + length)).toBe("world");
  });

  it("returns the leading word when the offset sits on it", () => {
    const [start, length] = getNearestWord("hello world", 2);
    expect("hello world".slice(start, start + length)).toBe("hello");
  });

  it("jumps to the nearest word when the offset lands on a separator", () => {
    const [start, length] = getNearestWord("ab cd", 2);
    expect("ab cd".slice(start, start + length)).toBe("ab");
  });

  it("clamps an out-of-range offset to the end of the text", () => {
    const [start, length] = getNearestWord("foo bar", 100);
    expect("foo bar".slice(start, start + length)).toBe("bar");
  });

  it("returns a start and length that stay inside the text for any offset", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme" }), fc.integer(), (text, offset) => {
        const [start, length] = getNearestWord(text, offset);
        expect(Number.isInteger(start)).toBe(true);
        expect(Number.isInteger(length)).toBe(true);
        expect(start).toBeGreaterThanOrEqual(0);
        expect(length).toBeGreaterThanOrEqual(0);
        expect(start + length).toBeLessThanOrEqual(text.length);
      }),
    );
  });
});

describe("getNearestWord — negative offset clamping", () => {
  it("clamps a negative offset to 0 and returns the leading word", () => {
    const [start, length] = getNearestWord("hello world", -5);
    expect("hello world".slice(start, start + length)).toBe("hello");
  });
});
