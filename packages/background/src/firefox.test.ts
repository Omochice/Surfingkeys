import { storageGetStub } from "@sk/test-support/helpers";
import { afterEach, describe, expect, it, vi } from "vitest";

import { firefoxSpecifics } from "./firefox";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("firefoxSpecifics.loadRawSettings", () => {
  it("overlays local storage on the defaults and leaves sync storage alone", async () => {
    const sync = { get: storageGetStub({ theme: "synced" }), set: vi.fn() };
    vi.stubGlobal("chrome", {
      storage: { local: { get: storageGetStub({ theme: "local", other: 1 }) }, sync },
      runtime: {},
    });

    const settings = await firefoxSpecifics.loadRawSettings(["theme", "z"], { theme: "", z: 1 });

    expect(settings).toEqual({ theme: "local", z: 1 });
    expect(sync.get).not.toHaveBeenCalled();
    expect(sync.set).not.toHaveBeenCalled();
  });
});

describe("firefoxSpecifics.getLatestHistoryItem", () => {
  it("leaves the matching and the limit to the browser's search over the whole history", async () => {
    const items = [{ id: "1", url: "https://q.test/" }];
    const search = vi.fn().mockResolvedValue(items);
    vi.stubGlobal("chrome", { history: { search } });

    expect(await firefoxSpecifics.getLatestHistoryItem("q", 7)).toEqual(items);
    expect(search.mock.calls).toEqual([[{ startTime: 0, text: "q", maxResults: 7 }]]);
  });
});

describe("firefoxSpecifics.getContainerName", () => {
  const containers: Record<string, { name: string }> = { c1: { name: "Work" } };

  it.each([
    ["the name of the sender tab's container", { cookieStoreId: "c1" }, "Work"],
    ["no name for a container that cannot be looked up", { cookieStoreId: "gone" }, null],
    ["no name for a tab without a container", {}, null],
  ])("answers %s", async (_case, tab, name) => {
    const get = async (id: string) => containers[id] ?? Promise.reject(new Error("unknown id"));
    vi.stubGlobal("browser", { contextualIdentities: { get } });
    const handler = firefoxSpecifics.getContainerName({});

    expect(await handler?.({}, { tab } as any, vi.fn())).toEqual({ name });
  });
});
