// Helpers shared by the landing page editor, the public pages and the server
// actions. No server-only or client-only imports, so all three can use them.
import type { Data } from "@puckeditor/core";

export type PageData = Data;

export const PAGE_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
export const WORKSPACE_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
export const THEME_COLOR = /^#[0-9a-fA-F]{6}$/;
export const LIVOFORM_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_DATA_BYTES = 500_000;
export const DEFAULT_THEME = "#2f3c29";

export const EMPTY_PAGE: PageData = { root: { props: {} }, content: [] };

export function pageSlug(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

/** Black or white text, whichever reads better on this colour (WCAG relative luminance). */
export function inkFor(hex: string): "#111111" | "#ffffff" {
  if (!THEME_COLOR.test(hex)) return "#ffffff";
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Contrast against white vs against near-black; pick the larger.
  const onWhite = 1.05 / (lum + 0.05);
  const onBlack = (lum + 0.05) / 0.0555;
  return onBlack >= onWhite ? "#111111" : "#ffffff";
}

/** Links on pages may go to web pages, email, phone or an anchor on the page; nothing else (no javascript:). */
export function safeHref(href: unknown): string {
  const h = typeof href === "string" ? href.trim() : "";
  if (!h) return "#";
  if (/^#[A-Za-z0-9_-]*$/.test(h)) return h;
  if (/^(mailto:|tel:)[^\s<>"]+$/i.test(h)) return h;
  if (/^https?:\/\/[^\s<>"]+$/i.test(h)) return h;
  if (/^\/[^\s<>"/][^\s<>"]*$/.test(h) || h === "/") return h;
  return "#";
}

/** Images must be https (or http) URLs. */
export function safeImageSrc(src: unknown): string | null {
  const s = typeof src === "string" ? src.trim() : "";
  return /^https?:\/\/[^\s<>"]+$/i.test(s) ? s : null;
}

/** Puts the business name into consent wording written with {business}. */
export function consentWording(text: unknown, business: string, address = ""): string {
  const t = typeof text === "string" && text.trim() ? text.trim() : "I agree to {business} contacting me about my enquiry. I can ask them to stop at any time.";
  // The database fills the same placeholders when it records what someone agreed to (submit_landing_form).
  return t.replaceAll("{business}", business).replaceAll("{address}", address).slice(0, 1000);
}

/** A Puck document we are willing to store: { root: object, content: array, zones?: object }. */
export function isPageData(x: unknown): x is PageData {
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  const d = x as Record<string, unknown>;
  if (!d.root || typeof d.root !== "object" || Array.isArray(d.root)) return false;
  if (!Array.isArray(d.content)) return false;
  if (d.zones !== undefined && (typeof d.zones !== "object" || d.zones === null || Array.isArray(d.zones))) return false;
  return d.content.every(isBlock);
}

function isBlock(b: unknown): boolean {
  if (!b || typeof b !== "object") return false;
  const { type, props } = b as { type?: unknown; props?: unknown };
  return typeof type === "string" && !!props && typeof props === "object";
}

type Block = { type: string; props: Record<string, unknown> };

/** Every block in the page, including ones inside slots (Columns) and legacy zones. */
export function allBlocks(data: PageData | null | undefined): Block[] {
  const out: Block[] = [];
  const visit = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const b of list) {
      if (!isBlock(b)) continue;
      const block = b as Block;
      out.push(block);
      for (const v of Object.values(block.props)) if (Array.isArray(v) && v.every(isBlock)) visit(v);
    }
  };
  visit(data?.content);
  for (const zone of Object.values(data?.zones ?? {})) visit(zone);
  return out;
}

export function findBlock(data: PageData | null | undefined, id: string, type?: string): Block | null {
  return allBlocks(data).find((b) => b.props.id === id && (!type || b.type === type)) ?? null;
}

export function blockCount(data: PageData | null | undefined): number {
  return Array.isArray(data?.content) ? data.content.length : 0;
}
