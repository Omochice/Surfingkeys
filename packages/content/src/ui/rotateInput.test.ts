import { describe, expect, it } from "vitest";

import { rotateInput } from "./rotateInput";

describe("rotateInput", () => {
  it("advances forward through the full list including the empty slot", () => {
    expect(rotateInput(["x", "y"], 0, { backward: false })).toEqual(["y", 1]);
    expect(rotateInput(["x", "y"], 1, { backward: false })).toEqual([undefined, 2]);
    expect(rotateInput(["x", "y"], 2, { backward: false })).toEqual(["x", 0]);
  });

  it("steps backward and wraps to the empty slot", () => {
    expect(rotateInput(["x", "y"], 0, { backward: true })).toEqual([undefined, 2]);
  });

  it("restricts rotation to entries that extend the typed prefix", () => {
    expect(rotateInput(["aa", "ab", "bc"], 0, { backward: false, prefix: "a" })).toEqual(["ab", 1]);
  });

  it("returns the typed prefix itself when rotating onto the empty slot", () => {
    expect(rotateInput(["aa", "ab"], 1, { backward: false, prefix: "a" })).toEqual(["a", 2]);
  });
});

describe("rotateInput — additional branches", () => {
  it("clamps curr to list.length when it exceeds the filtered list size", () => {
    expect(rotateInput(["aa", "ab", "bc"], 5, { backward: false, prefix: "a" })).toEqual(["aa", 0]);
  });

  it("steps backward through a prefix-filtered list", () => {
    expect(rotateInput(["aa", "ab", "bc"], 1, { backward: true, prefix: "a" })).toEqual(["aa", 0]);
  });

  it("returns str when rotating past the last filtered entry backward", () => {
    expect(rotateInput(["aa", "ab", "bc"], 0, { backward: true, prefix: "a" })).toEqual(["a", 2]);
  });

  it("wraps forward from the last slot back to the first entry", () => {
    expect(rotateInput(["x", "y"], 2, { backward: false })).toEqual(["x", 0]);
  });
});
