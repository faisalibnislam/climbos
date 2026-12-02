// @vitest-environment jsdom
// The page's half of the Mac window chrome (mac-chrome.ts): drag areas minus what's clickable or floating, the
// window buttons' spot, the window's state on <html>, the page's theme, and what it reports to the app.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopBridge } from "@/lib/desktop/bridge";
import { applyWindowState, buttonSpot, installMacChrome, measureRegions, pageTheme } from "./mac-chrome";

function place(el: Element, r: [number, number, number, number]) {
  el.getBoundingClientRect = () => ({ left: r[0], top: r[1], width: r[2], height: r[3], right: r[0] + r[2], bottom: r[1] + r[3], x: r[0], y: r[1], toJSON: () => ({}) }) as DOMRect;
}

afterEach(() => {
  document.body.innerHTML = "";
  for (const a of ["data-window-active", "data-fullscreen", "data-keyboard-navigation", "data-theme", "data-input"]) document.documentElement.removeAttribute(a);
});

describe("drag areas", () => {
  it("are the .ui-drag areas minus what's clickable in them and whatever floats", () => {
    document.body.innerHTML = `
      <div class="ui-drag" id="top"><button id="b">Collapse</button><span id="t">climbOS</span></div>
      <div class="ui-drag" id="hidden"></div>
      <div role="menu" id="m"></div>
      <button id="outside">Not in a drag area</button>`;
    place(document.getElementById("top")!, [0, 0, 240, 44]);
    place(document.getElementById("b")!, [200, 8, 28, 28]);
    place(document.getElementById("t")!, [16, 12, 60, 20]);
    place(document.getElementById("hidden")!, [0, 0, 0, 0]);
    place(document.getElementById("m")!, [10, 30, 180, 200]);
    place(document.getElementById("outside")!, [300, 0, 80, 30]);
    expect(measureRegions(document)).toEqual({ drag: [[0, 0, 240, 44]], noDrag: [[200, 8, 28, 28], [10, 30, 180, 200]] });
  });
});

describe("the window buttons' spot", () => {
  it("is the page's empty box, or the app's default before there is one", () => {
    expect(buttonSpot(document)).toEqual({ x: 16, y: 12, height: 20 });
    document.body.innerHTML = '<span data-window-buttons=""></span>';
    place(document.querySelector("[data-window-buttons]")!, [20, 14, 54, 18]);
    expect(buttonSpot(document)).toEqual({ x: 20, y: 14, height: 18 });
  });
});

describe("the window's state and theme", () => {
  it("marks <html> for the CSS", () => {
    const root = document.documentElement;
    applyWindowState(root, { active: false, fullscreen: true, keyboard: true });
    expect(root.getAttribute("data-window-active")).toBe("false");
    expect(root.hasAttribute("data-fullscreen")).toBe(true);
    expect(root.getAttribute("data-keyboard-navigation")).toBe("true");
    applyWindowState(root, { active: true, fullscreen: false });
    expect(root.getAttribute("data-window-active")).toBe("true");
    expect(root.hasAttribute("data-fullscreen")).toBe(false);
    expect(root.hasAttribute("data-keyboard-navigation")).toBe(false);
  });

  it("is the picked theme, or the Mac's when following the system", () => {
    const root = document.documentElement;
    expect(pageTheme(root, true)).toEqual({ theme: "dark", system: true });
    root.setAttribute("data-theme", "light");
    expect(pageTheme(root, true)).toEqual({ theme: "light", system: false });
  });
});

describe("installMacChrome", () => {
  it("reports areas, the spot and the theme, and shows focus rings only after the keyboard", async () => {
    const sent: { plugin: string; method: string; options?: Record<string, unknown> }[] = [];
    const bridge = {
      available: true,
      boot: null,
      has: () => true,
      call: async () => ({}),
      quietly: async (plugin: string, method: string, options?: Record<string, unknown>) => {
        sent.push({ plugin, method, options });
        return method === "state" ? { active: false, fullscreen: false, keyboard: false } : {};
      },
      on: () => () => {},
    } as unknown as DesktopBridge;
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    document.body.innerHTML = '<div class="ui-drag" id="top"></div>';
    place(document.getElementById("top")!, [0, 0, 800, 8]);
    const stop = installMacChrome(bridge, window);
    await new Promise((r) => setTimeout(r, 150));
    expect(sent).toContainEqual({ plugin: "Window", method: "setDragRegions", options: { drag: [[0, 0, 800, 8]], noDrag: [] } });
    expect(sent).toContainEqual({ plugin: "Window", method: "placeButtons", options: { x: 16, y: 12, height: 20 } });
    expect(sent).toContainEqual({ plugin: "Window", method: "setTheme", options: { theme: "light", system: true } });
    expect(document.documentElement.getAttribute("data-window-active")).toBe("false");
    // The app tells the page about its window through __climbosChrome.
    (window as unknown as { __climbosChrome: (s: object) => void }).__climbosChrome({ active: true, fullscreen: true });
    expect(document.documentElement.hasAttribute("data-fullscreen")).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    expect(document.documentElement.getAttribute("data-input")).toBe("keyboard");
    document.dispatchEvent(new Event("pointerdown"));
    expect(document.documentElement.getAttribute("data-input")).toBe("pointer");
    // A picked theme goes to the app.
    document.documentElement.setAttribute("data-theme", "dark");
    await Promise.resolve();
    expect(sent).toContainEqual({ plugin: "Window", method: "setTheme", options: { theme: "dark", system: false } });
    stop();
    vi.unstubAllGlobals();
  });
});
