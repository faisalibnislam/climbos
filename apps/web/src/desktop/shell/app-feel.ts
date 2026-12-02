// What makes the climbOS window feel like a Mac app rather than a web page (desktop bundle only; the web build on
// climbos.app is unchanged). Installed once by the bundle's root layout (./root.tsx):
//
// - Right-click: no web view menu (Reload, Back, Inspect Element…) in the release app. Text fields keep the native
//   Cut / Copy / Paste menu (it has no Reload or Back, and the release web view isn't inspectable, so no Inspect),
//   selected text keeps Copy and Look Up, links get climbOS's small link menu, rows and record headers get their
//   own "⋯" menu at the pointer, and everything else gets nothing. climbOS Dev keeps the web view menu (with
//   Inspect Element) where climbOS has no menu of its own, and Option-right-click shows it anywhere.
// - The Menu key or Shift+F10 opens the focused row's or record's menu.
// - UI chrome can't be selected by dragging; content (table cells, emails, notes, messages, answers, code) can.
// - Icons, logos, avatars and links don't drag out as ghost images or files; real drag features keep working.
// - A click on a link to another site opens it in the Mac's default browser (the shell's opener), never in the window.
// - No reload, zoom or back-swipe: ⌘R, ⌘⇧R, F5, ⌘+ / ⌘− / ⌘0 (climbOS has no text size of its own) and pinch-zoom do
//   nothing. climbOS Dev keeps ⌘R (and F5) as a reload.

import { MENU_OPEN_AT, openMenuAt, type ContextMenuKind } from "@/components/ui/menu";
import { openInBrowser, webUrl } from "@/lib/open-external";

/** Set on <html> by the shell in climbOS Dev (apps/mac/src-tauri/src/lib.rs `mark_dev_page`), and by `vite` dev. */
export const DEV_ATTRIBUTE = "data-climbos-dev";

export function isDevWindow(doc: Document = document): boolean {
  return doc.documentElement.hasAttribute(DEV_ATTRIBUTE);
}

/** Text the person types into: their own native menu (Cut / Copy / Paste / Select all) and keys. */
const EDITABLE = 'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]):not([type="color"]), textarea, select, [contenteditable]:not([contenteditable="false"])';

/** UI chrome: never highlighted by dragging, and neither is anything inside it (except text fields). */
export const CHROME_SELECTOR = [
  "button",
  "nav",
  "label",
  "legend",
  "summary",
  "thead",
  "[role=button]",
  "[role=tab]",
  "[role=tablist]",
  "[role=toolbar]",
  "[role=menu]",
  "[role=menuitem]",
  "[role=option]",
  "[role=listbox]",
  "[role=checkbox]",
  "[role=radio]",
  "[role=switch]",
  "[role=slider]",
  "[role=navigation]",
  "[role=tooltip]",
  "[data-chrome]",
].join(", ");

/**
 * Content: selectable and copyable. Table cells, record fields (dd), paragraphs and list items (notes, messages,
 * assistant answers), code, and anything marked `data-selectable` or Tailwind's `select-text`.
 */
export const CONTENT_SELECTOR = ["td", "th[scope=row]", "dd", "p", "li", "pre", "code", "kbd", "samp", "blockquote", "address", "figcaption", "[role=log]", "[data-selectable]", ".select-text"].join(", ");

/** Whether dragging over `el` highlights it, the same answer as the stylesheet below. */
export function isSelectable(el: Element): boolean {
  if (el.closest(EDITABLE)) return true;
  if (el.closest(CHROME_SELECTOR)) return false;
  return !!el.closest(CONTENT_SELECTOR);
}

const where = (selector: string) => `:where(${selector})`;

/** The stylesheet behind isSelectable and the image and link drag rule (zero specificity: utilities still win). */
export function appFeelCss(): string {
  const none = "-webkit-user-select: none; user-select: none;";
  const text = "-webkit-user-select: text; user-select: text;";
  return [
    `html { ${none} }`,
    `${where(CONTENT_SELECTOR)} { ${text} }`,
    `${where(CHROME_SELECTOR)}, ${where(CHROME_SELECTOR)} * { ${none} }`,
    `${where(EDITABLE)}, ${where('[contenteditable]:not([contenteditable="false"])')} * { ${text} }`,
    // Icons, logos, avatars and links stay put; an element that opts in with draggable="true" still drags.
    `${where('img:not([draggable="true"]), svg, a:not([draggable="true"])')} { -webkit-user-drag: none; }`,
  ].join("\n");
}

// ── Right-click ─────────────────────────────────────────────────────────────────────────────────────────────────

const ROW = "[data-context-row]";
const RECORD = "[data-context-record]";
const trigger = (scope: ParentNode, kind: ContextMenuKind) => scope.querySelector<HTMLElement>(`[data-context-menu="${kind}"]`);

/** Whether the row's own tick box is ticked (Base UI's checkbox, or a plain one). */
function ticked(row: Element): boolean {
  return !!row.querySelector('[role="checkbox"][aria-checked="true"], input[type="checkbox"]:checked');
}

/** The ticked rows beside `row` (the same table or list). */
function tickedRows(row: Element): number {
  const container = row.parentElement;
  if (!container) return 0;
  return [...container.children].filter((r) => r.matches(ROW) && ticked(r)).length;
}

/** Whether the click lands inside the current text selection. */
function inSelection(target: Node, win: Window): boolean {
  const sel = win.getSelection();
  if (!sel || sel.isCollapsed || !sel.toString().trim()) return false;
  for (let i = 0; i < sel.rangeCount; i++) if (sel.getRangeAt(i).intersectsNode(target)) return true;
  return false;
}

/** A link worth a menu: one in the app, an external web page, or an email address or phone number. */
function linkOf(target: Element, win: Window): HTMLAnchorElement | null {
  const a = target.closest<HTMLAnchorElement>("a[href]");
  if (!a) return null;
  try {
    const url = new URL(a.href, win.location.href);
    return /^(https?|mailto|tel):$/.test(url.protocol) || url.origin === win.location.origin ? a : null;
  } catch {
    return null;
  }
}

export function isExternalLink(href: string, win: Window = window): boolean {
  try {
    return new URL(href, win.location.href).origin !== win.location.origin;
  } catch {
    return false;
  }
}

export type ContextDecision =
  | { kind: "native" } // leave the web view's own menu
  | { kind: "none" } // no menu at all
  | { kind: "menu"; trigger: HTMLElement; data?: unknown }; // a climbOS menu

/**
 * What a right-click on `target` gets. Text fields and selected text: the native menu. A row or record header:
 * its own menu (a row inside a multi-row selection: the bulk menu). A link: the link menu (external links win
 * over their row's menu; in-app links in a row get the row's menu, which opens it). Otherwise nothing, or in
 * climbOS Dev the web view's menu.
 */
export function decideContextMenu(target: EventTarget | null, opts: { dev: boolean; altKey?: boolean; doc?: Document; selected?: boolean }): ContextDecision {
  const doc = opts.doc ?? document;
  const win = doc.defaultView ?? window;
  const fallback: ContextDecision = opts.dev ? { kind: "native" } : { kind: "none" };
  if (!(target instanceof win.Node)) return fallback;
  const el = target instanceof win.Element ? target : target.parentElement;
  if (!el) return fallback;
  // climbOS Dev: Option-right-click is always the web view's menu (Inspect Element).
  if (opts.dev && opts.altKey) return { kind: "native" };
  if (el.closest(EDITABLE)) return { kind: "native" };
  if (opts.selected ?? inSelection(target, win)) return { kind: "native" };
  const link = linkOf(el, win);
  const linkMenu = link ? trigger(doc, "link") : null;
  const linkDecision: ContextDecision | null = link && linkMenu ? { kind: "menu", trigger: linkMenu, data: { href: link.href, element: link } } : null;
  if (link && isExternalLink(link.href, win) && linkDecision) return linkDecision;
  const row = el.closest(ROW);
  if (row) {
    if (ticked(row) && tickedRows(row) > 1) {
      const bulk = trigger(doc, "bulk");
      if (bulk) return { kind: "menu", trigger: bulk };
    }
    const own = trigger(row, "row");
    if (own) return { kind: "menu", trigger: own };
  }
  const record = el.closest(RECORD);
  if (record) {
    const own = trigger(record, "record");
    if (own) return { kind: "menu", trigger: own };
  }
  if (linkDecision) return linkDecision;
  return fallback;
}

/** Where a menu opened from the keyboard goes: under the focused element's left edge. */
function belowStart(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: r.left + Math.min(16, r.width / 2), y: r.bottom };
}

// ── Keys ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type KeyDecision = "block" | "reload" | "menu" | "pass";

/** What the window does with a key: reload and zoom keys are blocked (climbOS Dev reloads on ⌘R and F5). */
export function decideKey(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">, dev: boolean): KeyDecision {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const cmd = e.metaKey || e.ctrlKey;
  if (key === "ContextMenu" || (key === "F10" && e.shiftKey && !cmd && !e.altKey)) return "menu";
  if (key === "F5" || (cmd && (key === "r" || e.code === "KeyR"))) return dev && !e.shiftKey ? "reload" : "block";
  if (cmd && !e.altKey && ["=", "+", "-", "_", "0"].includes(key)) return "block";
  return "pass";
}

// ── Install ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Installs the handlers and stylesheet; returns the undo (the root layout's effect cleanup). */
export function installAppFeel(doc: Document = document): () => void {
  const win = doc.defaultView ?? window;
  const style = doc.createElement("style");
  style.dataset.appFeel = "";
  style.textContent = appFeelCss();
  doc.head.appendChild(style);

  // On a Mac, WebKit selects the word under a right-click before the page sees "contextmenu". Whether the click
  // landed in a selection is read at the press, so that word doesn't turn a row's menu into the Copy menu.
  let press: { at: number; selected: boolean } | null = null;
  const onMouseDown = (e: MouseEvent) => {
    if (e.button === 2 || (e.button === 0 && e.ctrlKey)) press = { at: Date.now(), selected: !!e.target && e.target instanceof win.Node && inSelection(e.target, win) };
  };

  const onContextMenu = (e: MouseEvent) => {
    // A climbOS component that handled it already (Base UI's own context menus).
    if (e.defaultPrevented) return;
    const selected = press && Date.now() - press.at < 1500 ? press.selected : undefined;
    press = null;
    const decision = decideContextMenu(e.target, { dev: isDevWindow(doc), altKey: e.altKey, doc, selected });
    if (decision.kind === "native") return;
    e.preventDefault();
    // The word WebKit selected for its own menu goes again: climbOS's menu (or none) shows instead.
    if (selected === false) win.getSelection()?.removeAllRanges();
    if (decision.kind === "menu") {
      const origin = (e.target instanceof win.Element ? e.target : null)?.closest<HTMLElement>("a[href], button, [tabindex]") ?? null;
      openMenuAt(decision.trigger, { x: e.clientX, y: e.clientY, origin, data: decision.data });
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const what = decideKey(e, isDevWindow(doc));
    if (what === "pass") return;
    if (what === "menu") {
      const focused = doc.activeElement instanceof win.HTMLElement ? doc.activeElement : null;
      // A text field's own menu key, and anything without a climbOS menu, are left alone.
      if (!focused || focused === doc.body || focused.closest(EDITABLE)) return;
      const decision = decideContextMenu(focused, { dev: false, doc });
      if (decision.kind !== "menu") return;
      e.preventDefault();
      openMenuAt(decision.trigger, { ...belowStart(focused), origin: focused, data: decision.data });
      return;
    }
    e.preventDefault();
    if (what === "reload") win.location.reload();
  };

  // Images and links don't drag out as ghost images or files; an element that opts in (draggable="true") still drags.
  const onDragStart = (e: DragEvent) => {
    const el = e.target instanceof win.Element ? e.target : null;
    if (!el || el.closest('[draggable="true"]')) return;
    if (el.closest("a[href], img, svg") || el instanceof win.HTMLImageElement) e.preventDefault();
  };

  // A link to another site opens in the person's browser, not in the climbOS window (or nowhere).
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const a = (e.target instanceof win.Element ? e.target : null)?.closest<HTMLAnchorElement>("a[href]");
    if (!a || a.hasAttribute("download") || !isExternalLink(a.href, win) || !webUrl(a.href)) return;
    e.preventDefault();
    void openInBrowser(a.href);
  };

  // Pinch-zoom: WebKit's gesture events, and the ctrl-wheel a trackpad pinch sends.
  const stopGesture = (e: Event) => e.preventDefault();
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey) e.preventDefault();
  };

  doc.addEventListener("mousedown", onMouseDown, true);
  doc.addEventListener("contextmenu", onContextMenu);
  win.addEventListener("keydown", onKeyDown, true);
  doc.addEventListener("dragstart", onDragStart, true);
  doc.addEventListener("click", onClick);
  doc.addEventListener("gesturestart", stopGesture, { passive: false });
  doc.addEventListener("gesturechange", stopGesture, { passive: false });
  win.addEventListener("wheel", onWheel, { passive: false });
  return () => {
    style.remove();
    doc.removeEventListener("mousedown", onMouseDown, true);
    doc.removeEventListener("contextmenu", onContextMenu);
    win.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("dragstart", onDragStart, true);
    doc.removeEventListener("click", onClick);
    doc.removeEventListener("gesturestart", stopGesture);
    doc.removeEventListener("gesturechange", stopGesture);
    win.removeEventListener("wheel", onWheel);
  };
}

export { MENU_OPEN_AT };
