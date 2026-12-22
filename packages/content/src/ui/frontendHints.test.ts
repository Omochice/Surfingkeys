/**
 * Kept apart from frontend.test.ts because that file stubs Solid's signals and rendering, while
 * hint labels live in the elements Solid renders and keeps between two openings of a popup.
 */

import { notify, request } from "@sk/messaging/runtime";
import { flush } from "@sk/test-support/helpers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./omnibar", () => ({
  default: vi.fn(() => ({ command: vi.fn(), mappings: { getWords: () => [] }, onShow: vi.fn() })),
}));

vi.mock("./command", () => ({ default: vi.fn() }));

vi.mock("@sk/messaging/runtime", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@sk/messaging/runtime")>();
  return { ...orig, notify: vi.fn(), request: vi.fn(() => new Promise(() => {})) };
});

document.body.innerHTML = `
  <style id="sk_theme"></style>
  <div id="sk_omnibar" style="display:none"></div>
  <div id="sk_status" style="display:none"></div>
  <div id="sk_usage" style="display:none"></div>
  <div id="sk_popup" style="display:none"></div>
  <div id="sk_tabs" style="display:none"></div>
  <div id="sk_banner" style="display:none"></div>
  <div id="sk_bubble" style="display:none">
    <div class="sk_bubble_content"></div>
    <div class="sk_arrow"></div>
  </div>
  <div id="sk_keystroke" style="display:none"></div>
`;

let Front: any;

beforeAll(async () => {
  const mod = await import("./frontend");
  Front = mod.default;
});

beforeEach(() => {
  vi.spyOn(window, "focus").mockImplementation(() => {});
  Front.actions["initFrontend"]({ origin: window.location.origin, winSize: [1280, 800] });
});

afterEach(() => {
  Front.hidePopup();
  vi.mocked(notify).mockClear();
  vi.mocked(request).mockReset();
  vi.restoreAllMocks();
});

function press(key: string, keyCode: number): void {
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true }),
  );
}

const hintsIn = (selector: string): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>(`${selector} .sk_tab_hint`));

describe("tab chooser hints", () => {
  const openTabChooser = async (): Promise<void> => {
    vi.mocked(request).mockImplementation((): Promise<any> =>
      Promise.resolve({
        tabs: Array.from({ length: 20 }, (_, id) => ({
          id,
          windowId: 1,
          title: `tab ${id}`,
          url: `https://example.com/${id}`,
          active: id === 0,
        })),
      }),
    );
    Front.actions["chooseTab"]();
    await flush();
  };

  it("forgets a half-typed label once the chooser is closed", async () => {
    await openTabChooser();
    press("a", 65);
    press("Escape", 27);
    expect(document.getElementById("sk_tabs")!.style.display).toBe("none");

    await openTabChooser();
    const tabId = hintsIn("#sk_tabs").findIndex((hint) => hint.textContent === "D") + 1;
    expect(tabId).toBeGreaterThan(0);
    press("d", 68);

    expect(notify).toHaveBeenCalledWith("focusTab", { windowId: 1, tabId });
  });
});
