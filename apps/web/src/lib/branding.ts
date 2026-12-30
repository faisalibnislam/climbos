// What the Branding page works out by itself, apart from how it looks: what isn't saved yet over what is, colors as people type them, and what its preview may hold.
import { contrast, type EmailKind, FONTS, type Look, readable, type Wording } from "@climbos/engine/brand";
import type { Answer } from "./call";

export type Saved = Answer<"looks.get">;
type Brand = Pick<Saved, "on" | "company" | "color" | "website" | "footer">;
export type LookPart = { [K in keyof Look]?: Look[K] extends string | number ? Look[K] : Partial<Look[K]> };
/** Something changed and not saved yet: only the fields it is about. */
export type Change = { brand?: Partial<Brand>; look?: LookPart; words?: Partial<Record<EmailKind, Partial<Wording>>> };

type Bag = Record<string, unknown>;
const isBag = (x: unknown): x is Bag => x !== null && typeof x === "object" && !Array.isArray(x);
const over = <T>(a: T, b: unknown): T => { const out: Bag = { ...(a as Bag) }; for (const [k, x] of Object.entries((b ?? {}) as Bag)) if (x !== undefined) out[k] = isBag(x) && isBag(out[k]) ? over(out[k], x) : x; return out as T; };
/** Two changes as one, where the later wins. */
export const both = (a: Change, b: Change): Change => over(a, b);
/** The settings as they are with a change that isn't saved yet. A header and a button that nobody gave a color of their own follow the main one, as on the server. */
export function changed(s: Saved, c: Change): Saved {
  const color = c.brand?.color, { header, button } = s.look.color, follow = (was: string) => (color && was === s.color ? color : was), wordings = { ...s.wordings };
  for (const [kind, words] of Object.entries(c.words ?? {}) as [EmailKind, Partial<Wording>][]) wordings[kind] = { subject: "", heading: "", message: "", button: "", ...wordings[kind], ...words };
  return { ...s, ...c.brand, look: over({ ...s.look, color: { ...s.look.color, header: follow(header), button: follow(button) } }, c.look), wordings };
}
/** What is kept of typed words. climbOS's own are kept as none, so that they stay climbOS's. */
export const tidyWords = (typed: Partial<Wording>, usual: Wording): Partial<Wording> => Object.fromEntries(Object.entries(typed).map(([k, t]) => [k, !t.trim() || t.trim() === usual[k as keyof Wording] ? "" : t]));

const two = (n: number) => n.toString(16).padStart(2, "0");
/** A color as people write or copy it: with or without #, three digits or six, or red, green and blue. Null when it isn't one yet. */
export function readColor(typed: string): string | null {
  const t = typed.trim().toLowerCase(), hex = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/.exec(t)?.[1];
  // Three digits alone could be the start of six, so only with # do they count as a color.
  if (hex) return hex.length === 6 ? `#${hex}` : t.startsWith("#") ? `#${[...hex].map((c) => c + c).join("")}` : null;
  const rgb = /^(?:rgb\()?\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)?$/.exec(t)?.slice(1).map(Number);
  return rgb?.every((n) => n <= 255) ? `#${rgb.map(two).join("")}` : null;
}
const SHADES = ["very light", "light", "bright", "strong", "dark", "very dark"], GRAYS = ["White", "Gray, very light", "Gray, light", "Gray", "Gray, dark", "Black"], HUES: Record<string, string> = {
  Red: "fee0dd feaba4 ef6661 c53637 862726 491513", Orange: "fee1d1 fdb081 e77412 af5504 783903 431c00", Yellow: "f5e7c3 e0c16d b99305 8b6e01 5f4a00 342701", Lime: "e0eeca b4d181 81a904 607e06 405600 212e00",
  Green: "d1f2d7 8fd89e 2eb45c 0c883f 035d28 013313", Teal: "c3f3ef 60dbd4 17aea8 0f827d 085955 00302e", Blue: "d7eafe 97c9fd 319cfc 0074c8 014f8a 002a4e", Indigo: "e2e7fd b3c0ff 7c8cfd 5761d8 3b4392 1e234f",
  Purple: "eee2fd d5b2fe b179eb 8b4ec4 5e3685 321c48", Pink: "fedee9 fda6c8 e6659e bc3577 802651 45142b", Gray: "ffffff edefec cdcecb 9d9f9c 686967 1f201e",
};
/** How many stand side by side. */
export const HUE_COUNT = Object.keys(HUES).length;
/** Equally light across each row (OKLCH), so that a row can be gone along. */
export const PALETTE: { hex: string; name: string }[] = SHADES.flatMap((shade, row) => Object.entries(HUES).map(([hue, all]) => ({ hex: `#${all.split(" ")[row]}`, name: hue === "Gray" ? GRAYS[row]! : `${hue}, ${shade}` })));

/** The chosen pairs that are hard to read, each in a sentence. Words on the header's and the button's color are black or white by themselves, whichever reads better. */
export function hardPairs({ color, header }: Look): string[] {
  const pairs: [string, string, string][] = [["The text is hard to read on the paper", color.ink, color.paper]];
  if (header === "color") pairs.push(["The words in the header are hard to read", readable(color.header), color.header]);
  pairs.push(["The words on the button are hard to read", readable(color.button), color.button]);
  // Cut, not rounded, or 4.46 would be said to be 4.5.
  return pairs.flatMap(([what, a, b]) => { const c = contrast(a, b); return c < 4.5 ? [`${what}: ${Math.floor(c * 10) / 10} to 1, and 4.5 is enough.`] : []; });
}

/** What the text becomes with something put in at the cursor, and where the cursor stands then. Null when there is no room. */
export function insertAt(text: string, from: number, to: number, piece: string, most: number): { text: string; at: number } | null {
  const next = text.slice(0, from) + piece + text.slice(to);
  return next.length <= most ? { text: next, at: from + piece.length } : null;
}
/** The parts as they stand: those that were moved in their own order, any other at its usual place, as on the page (partsInOrder in the engine). */
export function inOrder<T extends string>(usual: readonly T[], order: readonly string[]): T[] {
  const moved = order.filter((p): p is T => (usual as readonly string[]).includes(p)), places = new Set<string>(moved);
  return usual.map((p) => (places.has(p) ? moved.shift()! : p));
}
/** The order with one part a place up or down, or none when it is the usual one again. */
export function moveIn<T extends string>(usual: readonly T[], order: readonly string[], part: T, by: 1 | -1): T[] {
  const now = inOrder(usual, order), at = now.indexOf(part), to = at + by;
  if (at >= 0 && to >= 0 && to < now.length) [now[at], now[to]] = [now[to]!, now[at]!];
  return now.every((p, n) => p === usual[n]) ? [] : now;
}
export const withHttps = (typed: string) => { const t = typed.trim(); return t && `https://${t.replace(/^https?:\/\//i, "")}`; };

/** Loads climbOS's own fonts, each only once something is written in it. A file that isn't there leaves the next font of the family. */
export const FONT_CSS = Object.values(FONTS).flatMap((f) => [[f.file, f.bold ? "400 500" : "400 700"], [f.bold, "600 700"]].flatMap(([file, weight]) => (file ? [`@font-face{font-family:'${f.name}';font-weight:${weight};font-display:swap;src:url('/fonts/${file}') format('woff2')}`] : []))).join("");

/** Each `light-dark(a, b)` as the one of the two that counts. WebKit goes by the screen here, whatever color-scheme says. */
function oneSide(css: string, dark: boolean): string {
  let out = "", from = 0;
  for (let at = css.indexOf("light-dark("); at >= 0; at = css.indexOf("light-dark(", from)) {
    const start = at + 11; let deep = 1, comma = -1, end = start;
    for (; end < css.length && deep; end++) { const c = css[end]; if (c === "(") deep++; else if (c === ")") deep--; else if (c === "," && deep === 1 && comma < 0) comma = end; }
    if (deep || comma < 0) break;
    out += css.slice(from, at) + oneSide((dark ? css.slice(comma + 1, end - 1) : css.slice(start, comma)).trim(), dark); from = end;
  }
  return out + css.slice(from);
}
const settled = (html: string, dark: boolean) => html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_, open: string, css: string, close: string) => open + oneSide(css, dark).replace(/\(prefers-color-scheme:\s*(dark|light)\)/g, (_, side: string) => ((side === "dark") === dark ? "(min-width:0px)" : "(max-width:0px)")) + close);

export type Medium = "email" | "report" | "pdf";
/** An email or a page as the preview shows it, in a frame that runs nothing. Its links lead nowhere, or pressing one would leave the preview empty. */
export function previewPage(html: string, o: { medium: Medium; dark: boolean; /** It opens at its end, where the change is. The frame is a stranger to this page, so it can't be told to scroll. */ end: boolean }): string {
  const night = o.medium === "report" && o.dark, css = [
    // A report has a light and a dark side, a printed one is on white, and an email keeps its colors everywhere.
    o.medium === "email" ? "" : `:root{color-scheme:${night ? "dark" : "light"}!important}`, o.medium === "pdf" ? "body{padding:48px!important;background:#fff}" : "",
    // A box that is filled from its end upwards starts at its end.
    o.end ? "html{height:100%;overflow:hidden}body{height:100vh;box-sizing:border-box;overflow-y:auto;display:flex;flex-direction:column-reverse}body>.all{flex:none;margin-bottom:auto}" : "",
  ].join("");
  let page = html.replace(/(<a\b[^>]*?)\s+href=(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "$1").replace(/url\('https?:\/\/[^/']+\/fonts\//g, "url('/fonts/");
  if (o.medium !== "email") page = settled(page, night);
  if (o.medium === "pdf") page = page.replaceAll("@media print", "@media all");
  if (o.end) page = page.replace(/<body\b[^>]*>/i, (b) => `${b}<div class="all">`).replace(/<\/body>/i, "</div></body>");
  return css ? page.replace(/<\/head>/i, `<style>${css}</style></head>`) : page;
}
