import { storageGetStub } from "@sk/test-support/helpers";
import { afterEach, describe, expect, it, vi } from "vitest";

import { chromeSpecifics } from "./chrome";

const g = globalThis as unknown as { chrome: any };
const realChrome = g.chrome;

afterEach(() => {
  g.chrome = realChrome;
});

type Visit = { url: string; minutesAgo: number };

/**
 * Answers `chrome.history.search` as Chromium does: one item per URL visited before `endTime`,
 * newest first, each reporting the URL's latest visit overall rather than the one that matched.
 */
function historySearchStub(visits: Visit[]) {
  const now = Date.now();
  const newestFirst = visits
    .map(({ url, minutesAgo }) => ({ url, time: now - minutesAgo * 60_000 }))
    .toSorted((a, b) => b.time - a.time);
  let calls = 0;
  return async (query: { endTime?: number; maxResults: number }) => {
    if (++calls > 50) {
      throw new Error("history.search called more than 50 times");
    }
    const inWindow = newestFirst.filter((visit) => visit.time < (query.endTime ?? Infinity));
    return [...new Set(inWindow.map((visit) => visit.url))]
      .slice(0, query.maxResults)
      .map((url) => ({
        id: url,
        url,
        lastVisitTime: newestFirst.find((visit) => visit.url === url)?.time,
      }));
  };
}

function pages(name: string, count: number, minutesAgo: number): Visit[] {
  return Array.from({ length: count }, (_, i) => ({
    url: `https://${name}${i}.test/`,
    minutesAgo: minutesAgo + i,
  }));
}

describe("chromeSpecifics.getLatestHistoryItem", () => {
  it("ends when no URL matches and one was visited again recently", async () => {
    g.chrome = {
      history: {
        search: historySearchStub([
          { url: "https://hot.test/", minutesAgo: 1 },
          ...pages("a", 9, 2),
          ...pages("b", 9, 12),
          { url: "https://hot.test/", minutesAgo: 60 },
        ]),
      },
    };

    expect(await chromeSpecifics.getLatestHistoryItem("z", 1)).toEqual([]);
  });

  it("lists each match once, including matches older than the first batch", async () => {
    g.chrome = {
      history: {
        search: historySearchStub([
          { url: "https://q.test/", minutesAgo: 1 },
          ...pages("a", 29, 2),
          ...pages("b", 5, 40),
          { url: "https://q-old.test/", minutesAgo: 50 },
          { url: "https://q.test/", minutesAgo: 60 },
        ]),
      },
    };

    const items = await chromeSpecifics.getLatestHistoryItem("q", 3);

    expect(items.map((item) => item.url)).toEqual(["https://q.test/", "https://q-old.test/"]);
  });

  it("returns only the newest matches up to the limit, ignoring case", async () => {
    g.chrome = { history: { search: historySearchStub(pages("q", 5, 1)) } };

    const items = await chromeSpecifics.getLatestHistoryItem("Q", 2);

    expect(items.map((item) => item.url)).toEqual(["https://q0.test/", "https://q1.test/"]);
  });
});

describe("chromeSpecifics.loadRawSettings", () => {
  function stubStorage(stored: Record<"local" | "sync", Record<string, unknown>>) {
    const area = (items: Record<string, unknown>) => ({
      get: storageGetStub(items),
      set: vi.fn().mockResolvedValue(undefined),
    });
    const storage = { local: area(stored.local), sync: area(stored.sync) };
    g.chrome = { storage, runtime: {} };
    return storage;
  }

  it("mirrors newer sync settings to local storage, except the other machine's localPath", async () => {
    const { local, sync } = stubStorage({
      local: { savedAt: 1, theme: "light" },
      sync: { savedAt: 2, theme: "dark", localPath: "file:///other-machine/sk.js" },
    });

    const settings = await chromeSpecifics.loadRawSettings(null, { theme: "", z: 7 });

    expect(settings).toEqual({ savedAt: 2, theme: "dark", z: 7 });
    expect(local.set.mock.calls).toEqual([[{ savedAt: 2, theme: "dark" }]]);
    expect(sync.set).not.toHaveBeenCalled();
  });

  it("mirrors newer local settings to sync storage, except localPath and its snippets", async () => {
    const stored = { savedAt: 3, theme: "dark", snippets: "s", localPath: "file:///sk.js" };
    const { local, sync } = stubStorage({
      local: stored,
      sync: { savedAt: 1, theme: "light" },
    });

    expect(await chromeSpecifics.loadRawSettings(null)).toEqual(stored);
    expect(sync.set.mock.calls).toEqual([[{ savedAt: 3, theme: "dark" }]]);
    expect(local.set).not.toHaveBeenCalled();
  });

  it("writes to neither storage when both were saved at the same time", async () => {
    const { local, sync } = stubStorage({
      local: { savedAt: 2, theme: "local", other: 1 },
      sync: { savedAt: 2, theme: "synced" },
    });

    const settings = await chromeSpecifics.loadRawSettings(["theme", "z"], { z: 7 });

    expect(settings).toEqual({ theme: "local", z: 7 });
    expect(local.set).not.toHaveBeenCalled();
    expect(sync.set).not.toHaveBeenCalled();
  });

  it("degrades gracefully when the sync write fails instead of rejecting", async () => {
    // Local is newer than sync, so the settings are mirrored to sync; that write is the one
    // rejecting here.
    g.chrome = {
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({ savedAt: 2, theme: "dark" }),
          set: vi.fn().mockResolvedValue(undefined),
        },
        sync: {
          get: vi.fn().mockResolvedValue({ savedAt: 1 }),
          set: vi.fn().mockRejectedValue(new Error("QUOTA_BYTES quota exceeded")),
        },
      },
      runtime: {},
    };

    const result = await chromeSpecifics.loadRawSettings(["theme"]);

    expect(result["theme"]).toBe("dark");
    expect(result["error"]).toMatch(/Settings sync may not work/);
  });

  it("keeps the localPath and snippets that only local storage holds when sync is newer", async () => {
    g.chrome = {
      storage: {
        local: {
          get: storageGetStub({
            savedAt: 1,
            localPath: "https://a.test/sk.js",
            snippets: "local();",
            blocklist: {},
          }),
          set: vi.fn().mockResolvedValue(undefined),
        },
        sync: { get: storageGetStub({ savedAt: 2, blocklist: { "https://b.test": 1 } }) },
      },
      runtime: {},
    };

    expect(await chromeSpecifics.loadRawSettings(null)).toEqual({
      savedAt: 2,
      blocklist: { "https://b.test": 1 },
      localPath: "https://a.test/sk.js",
      snippets: "local();",
    });
  });

  it("does not produce an unhandled rejection when the local write after a sync-wins merge fails", async () => {
    // Sync is newer than local, so the sync data is written back to local storage to keep local as
    // a cached copy; that write is the one rejecting here.
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      g.chrome = {
        storage: {
          local: {
            get: storageGetStub({ savedAt: 1, theme: "light" }),
            set: vi.fn().mockRejectedValue(new Error("QUOTA_BYTES_PER_ITEM quota exceeded")),
          },
          sync: {
            get: vi.fn().mockResolvedValue({ savedAt: 2, theme: "dark" }),
            set: vi.fn().mockResolvedValue(undefined),
          },
        },
        runtime: {},
      };

      const result = await chromeSpecifics.loadRawSettings(["theme"]);

      expect(result["theme"]).toBe("dark");
      await vi.waitFor(() => expect(errorSpy).toHaveBeenCalled());
    } finally {
      errorSpy.mockRestore();
    }
  });
});
