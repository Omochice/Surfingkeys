import { afterEach, describe, expect, it } from "vitest";

import { conf, getCaseSensitive, mergeConf } from "./conf";

const defaults = { ...conf };

afterEach(() => {
  Object.assign(conf, defaults);
});

describe("getCaseSensitive", () => {
  it("is true whenever caseSensitive is set, regardless of the query", () => {
    conf.caseSensitive = true;
    conf.smartCase = false;
    expect(getCaseSensitive("all lower")).toBe(true);
  });

  it("is true under smartCase only when the query contains an uppercase letter", () => {
    conf.caseSensitive = false;
    conf.smartCase = true;
    expect(getCaseSensitive("Hello")).toBe(true);
  });

  it("is false under smartCase when the query is all lowercase", () => {
    conf.caseSensitive = false;
    conf.smartCase = true;
    expect(getCaseSensitive("hello")).toBe(false);
  });

  it("is false when neither caseSensitive nor smartCase is set", () => {
    conf.caseSensitive = false;
    conf.smartCase = false;
    expect(getCaseSensitive("Hello")).toBe(false);
  });
});

describe("mergeConf", () => {
  it("overwrites conf with the settings that name a conf key", () => {
    mergeConf({ tabsThreshold: 42, hintAlign: "left" });

    expect(conf.tabsThreshold).toBe(42);
    expect(conf.hintAlign).toBe("left");
  });

  it("leaves conf keys that the settings omit unchanged", () => {
    mergeConf({ tabsThreshold: 42 });

    expect(conf).toEqual({ ...defaults, tabsThreshold: 42 });
  });

  it("returns the settings that are not conf keys without adding them to conf", () => {
    expect(mergeConf({ tabsThreshold: 42, theme: "dark" })).toEqual({ theme: "dark" });
    expect(conf).not.toHaveProperty("theme");
  });

  it("does not treat a key inherited by conf as a conf key", () => {
    const settings = { toString: "custom" };

    expect(mergeConf(settings)).toEqual(settings);
    expect(Object.hasOwn(conf, "toString")).toBe(false);
  });

  it("does not modify the settings it is given", () => {
    const settings = { tabsThreshold: 42, theme: "dark" };

    mergeConf(settings);

    expect(settings).toEqual({ tabsThreshold: 42, theme: "dark" });
  });
});
