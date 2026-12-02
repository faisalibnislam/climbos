// The page's half of climbOS for Mac's window chrome (the app's half: apps/mac/src-tauri/src/desktop/chrome.rs and
// native/Chrome.swift), after Folevi for Mac's chrome-page.js:
//
// - Drag areas: every `.ui-drag` area (the sidebar's top, the strip across the window's top), minus what's clickable
//   inside it and whatever floats over the page (menus, dialogs, popovers), measured and reported to the app, which
//   moves the window from them and zooms it on a double-click. WebKit has no -webkit-app-region.
// - The window buttons' spot: the `[data-window-buttons]` box the page keeps empty; the app puts the buttons there.
// - The window's state on <html>: data-window-active="false" while another window is in front, data-fullscreen in full
//   screen, data-keyboard-navigation with full keyboard access, and data-input="keyboard" once the keyboard moves
//   focus (focus rings show only then, app/mac.css).
// - The page's theme: Settings › Your profile's Light, Dark or System, told to the app so the window follows.

import { tokens } from "@climbos/design-tokens";
import type { DesktopBridge } from "@/lib/desktop/bridge";

export type Rect = [number, number, number, number];
export type Regions = { drag: Rect[]; noDrag: Rect[] };

const CLICKABLE = 'a, button, input, textarea, select, summary, [role="button"], [role="tab"], [role="combobox"], [role="switch"], [role="checkbox"], [role="menuitem"], [tabindex]:not([tabindex="-1"]), [contenteditable=""], [contenteditable="true"]';
const FLOATING = 'dialog[open], [role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [role="tooltip"], [data-floating], [data-base-ui-portal] > *';

const round = (n: number) => Math.round(n * 10) / 10;
const box = (r: DOMRect): Rect => [round(r.left), round(r.top), round(r.width), round(r.height)];
const shown = (r: DOMRect) => r.width > 0 && r.height > 0;

/** The page's drag areas and the clickable or floating areas over them (pure over the document; tested). */
export function measureRegions(doc: Document): Regions {
  const drag: Rect[] = [];
  const noDrag: Rect[] = [];
  doc.querySelectorAll<HTMLElement>(".ui-drag").forEach((area) => {
    if (drag.length >= 200) return;
    const r = area.getBoundingClientRect();
    if (!shown(r)) return;
    drag.push(box(r));
    area.querySelectorAll(CLICKABLE).forEach((el) => {
      const q = el.getBoundingClientRect();
      if (shown(q) && noDrag.length < 2000) noDrag.push(box(q));
    });
  });
  let floating: Element[] = [];
  try {
    floating = [...doc.querySelectorAll(`${FLOATING}, [popover]:popover-open`)];
  } catch {
    floating = [...doc.querySelectorAll(FLOATING)];
  }
  for (const f of floating) {
    const r = f.getBoundingClientRect();
    if (shown(r) && noDrag.length < 2000) noDrag.push(box(r));
  }
  return { drag, noDrag };
}

/** Where the page keeps room for the window buttons (CSS px), or the app's default spot. */
export function buttonSpot(doc: Document): { x: number; y: number; height: number } {
  const el = doc.querySelector<HTMLElement>("[data-window-buttons]");
  const r = el?.getBoundingClientRect();
  if (r && shown(r)) return { x: round(r.left), y: round(r.top), height: round(r.height) };
  return { ...tokens.mac["window-buttons"] };
}

/** The window's state, from the app, on <html>. */
export function applyWindowState(root: HTMLElement, s: { active?: boolean; fullscreen?: boolean; keyboard?: boolean }) {
  root.setAttribute("data-window-active", s.active === false ? "false" : "true");
  if (s.fullscreen === true) root.setAttribute("data-fullscreen", "");
  else root.removeAttribute("data-fullscreen");
  if (s.keyboard === true) root.setAttribute("data-keyboard-navigation", "true");
  else root.removeAttribute("data-keyboard-navigation");
}

/** The theme the page shows: the picked one, or the Mac's when it follows the system. */
export function pageTheme(root: HTMLElement, prefersDark: boolean): { theme: "light" | "dark"; system: boolean } {
  const t = root.getAttribute("data-theme");
  if (t === "light" || t === "dark") return { theme: t, system: false };
  return { theme: prefersDark ? "dark" : "light", system: true };
}

/** Keys that move focus or act on it: after one of these, focus rings show. */
const NAV_KEYS = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", " ", "Escape", "Home", "End", "PageUp", "PageDown"]);

/** Installs the chrome for this window; returns the function that takes it down. */
export function installMacChrome(bridge: DesktopBridge, win: Window = window): () => void {
  const doc = win.document;
  const root = doc.documentElement;
  const stops: (() => void)[] = [];
  const listen = (target: EventTarget, type: string, fn: (e: Event) => void, opts?: AddEventListenerOptions | boolean) => {
    target.addEventListener(type, fn, opts);
    stops.push(() => target.removeEventListener(type, fn, opts));
  };

  // The window's state, as the app reports it (and once now).
  Object.defineProperty(win, "__climbosChrome", { value: (s: Parameters<typeof applyWindowState>[1]) => applyWindowState(root, s ?? {}), configurable: true });
  void bridge.quietly<{ active: boolean; fullscreen: boolean; keyboard: boolean }>("Window", "state").then((s) => s && applyWindowState(root, s));

  // Focus rings after keyboard use only.
  listen(doc, "keydown", (e) => {
    const k = e as KeyboardEvent;
    if (NAV_KEYS.has(k.key) && !k.metaKey && !k.ctrlKey) root.setAttribute("data-input", "keyboard");
  }, true);
  listen(doc, "pointerdown", () => root.setAttribute("data-input", "pointer"), true);

  // Drag areas and the buttons' spot: on the next frame after anything changes (a window behind others gets no
  // frames, so a timer too), sent only when different.
  let lastRegions = "";
  let lastSpot = "";
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | 0 = 0;
  const report = () => {
    if (frame) win.cancelAnimationFrame(frame);
    if (timer) clearTimeout(timer);
    frame = 0;
    timer = 0;
    const regions = measureRegions(doc);
    const r = JSON.stringify(regions);
    if (r !== lastRegions) {
      lastRegions = r;
      void bridge.quietly("Window", "setDragRegions", regions);
    }
    if (!root.hasAttribute("data-fullscreen")) {
      const spot = buttonSpot(doc);
      const s = JSON.stringify(spot);
      if (s !== lastSpot) {
        lastSpot = s;
        void bridge.quietly("Window", "placeButtons", spot);
      }
    }
  };
  const soon = () => {
    if (!frame) frame = win.requestAnimationFrame(report);
    if (!timer) timer = setTimeout(report, 120);
  };
  // Typing in an editor changes nothing up there.
  const inEditor = (n: Node) => {
    const el = n.nodeType === 1 ? (n as Element) : n.parentElement;
    return !!el?.closest('[contenteditable="true"], [contenteditable=""], input, textarea');
  };
  const watch = new MutationObserver((records) => {
    if (records.some((r) => !inEditor(r.target))) soon();
  });
  watch.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "open", "hidden", "data-compact", "data-state", "data-fullscreen", "popover"] });
  stops.push(() => watch.disconnect());
  listen(win, "resize", soon);
  listen(doc, "transitionend", soon, true);
  listen(doc, "animationend", soon, true);
  listen(doc, "scroll", soon, true);
  soon();

  // The theme: the window follows Light, Dark, or the Mac's own setting.
  const mq = win.matchMedia?.("(prefers-color-scheme: dark)");
  let lastTheme = "";
  const tellTheme = () => {
    const t = pageTheme(root, !!mq?.matches);
    const key = `${t.theme}${t.system}`;
    if (key === lastTheme) return;
    lastTheme = key;
    void bridge.quietly("Window", "setTheme", t);
  };
  const themeWatch = new MutationObserver(tellTheme);
  themeWatch.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  stops.push(() => themeWatch.disconnect());
  if (mq) {
    mq.addEventListener("change", tellTheme);
    stops.push(() => mq.removeEventListener("change", tellTheme));
  }
  tellTheme();

  return () => {
    stops.forEach((s) => s());
    if (frame) win.cancelAnimationFrame(frame);
    if (timer) clearTimeout(timer);
  };
}
