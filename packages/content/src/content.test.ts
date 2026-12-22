import { runtime } from "@sk/messaging/runtime";
import { flush } from "@sk/test-support/helpers";
import { afterEach, describe, expect, it, vi } from "vitest";

import { start } from "./content";

vi.mock("@sk/messaging/runtime", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@sk/messaging/runtime")>();
  const responses: Record<string, unknown> = {
    getSettings: { settings: {} },
    getState: { state: "enabled" },
    tabURLAccessed: { index: 3 },
  };
  return {
    ...orig,
    notify: vi.fn(),
    request: vi.fn((action: string) =>
      action in responses ? Promise.resolve(responses[action]) : new Promise(() => {}),
    ),
  };
});

describe("start — tab index in the title", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.querySelector("title")?.remove();
  });

  const settle = async (): Promise<void> => {
    await flush();
    await flush();
  };

  it("prefixes a title that is parsed only after the index has arrived", async () => {
    const readyState = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");

    start({});
    await settle();
    const title = document.createElement("title");
    title.textContent = "Late";
    document.head.append(title);
    readyState.mockReturnValue("interactive");
    document.dispatchEvent(new Event("DOMContentLoaded"));
    await settle();

    expect(document.title).toBe("3|Late");
  });

  it("shows the index the tab has moved to while the title was still being parsed", async () => {
    const on = vi.spyOn(runtime, "on");
    const readyState = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");

    start({});
    await settle();
    const onTabIndexChange = on.mock.calls.find(([subject]) => subject === "tabIndexChange")?.[1];
    onTabIndexChange?.({ index: 4 });
    await settle();
    expect(document.querySelector("title")).toBeNull();
    const title = document.createElement("title");
    title.textContent = "Late";
    document.head.append(title);
    readyState.mockReturnValue("interactive");
    document.dispatchEvent(new Event("DOMContentLoaded"));
    await settle();

    expect(document.title).toBe("4|Late");
  });
});
