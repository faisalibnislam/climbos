// What stands on the screen a picture was just taken of, for the Design council: words, buttons, links, fields and pictures, each with its place in the picture. Their letters are measured in the page, and the contrast in a second picture without the letters, as craft.ts does it.
// A page can change what the scripts here bring back, so nothing of it is taken as it comes. What can't be measured for sure is left out.
import { craftScripts, cutUnits, MOST_THINGS, THING_LETTERS, viewport, imageScale, type Thing } from "@climbos/engine";
import sharp from "sharp";
import { FADES, type CloudBrowser } from "./browser.ts";
import { lum } from "./craft.ts";

type Rect = [x: number, y: number, w: number, h: number];
/** `ink` is where its letters are and what color they have, when that can be told. */
type Raw = { text: string; kind: string; at: Rect; size?: number; ink?: { at: Rect; c: [number, number, number]; a: number } };
const KINDS: readonly string[] = ["text", "button", "link", "field", "image"] satisfies Thing["kind"][];
/** Everything of an element that the scripts below need, through open components too. */
export const DEEP = String.raw`const norm = t => String(t || '').replace(/\s+/g, ' ').trim(), parentOf = e => e.assignedSlot || e.parentElement || (e.getRootNode() && e.getRootNode().host) || null, up = (e, s) => { for (; e; e = parentOf(e)) if (e.matches(s)) return e; return null; };
const visible = el => { if (el.checkVisibility) return el.checkVisibility({opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true}); const s = getComputedStyle(el); return s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0.05; };
const under = (x, y) => { let e = document.elementFromPoint(x, y); while (e && e.shadowRoot) { const d = e.shadowRoot.elementFromPoint(x, y); if (!d || d === e) break; e = d; } return e; }, holds = (a, b) => { for (; b; b = parentOf(b)) if (b === a) return true; return false; };
const BUTTON = 'button,summary,[role=button],[role=tab],[role=menuitem],[role=switch],[role=checkbox],[role=radio],input[type=submit],input[type=button],input[type=reset],input[type=image]', LINK = 'a[href],[role=link]', FIELD = 'input:not([type=hidden],[type=submit],[type=button],[type=reset],[type=image]),select,textarea,[contenteditable=true],[contenteditable=""],[role=textbox],[role=combobox],[role=searchbox]';
const pointed = el => norm((el.getAttribute('aria-labelledby') || '').split(/\s+/).map(i => ((i && el.getRootNode().getElementById && el.getRootNode().getElementById(i)) || {}).textContent || '').join(' '));
const nameOf = el => el.matches(FIELD) ? pointed(el) || norm(el.getAttribute('aria-label')) || norm(el.labels && el.labels[0] ? el.labels[0].innerText : '') || norm(el.getAttribute('placeholder') || el.title || el.name) : norm(el.innerText) .replace(/^[^\p{L}\p{N}]*$/u, '') || pointed(el) || norm(el.getAttribute('aria-label')) || norm(el.matches('input') ? el.value || el.alt : '') || norm(el.title) || norm((el.querySelector('img[alt]') || {}).alt) || norm(el.innerText);`;
const THINGS = `${DEEP}${String.raw`
const W = innerWidth, H = innerHeight, out = [], text = new Set(), all = [], cx = document.createElement('canvas').getContext('2d', {willReadFrequently: true}), rgb = c => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); return Array.from(cx.getImageData(0, 0, 1, 1).data); };
const into = r => { for (const e of r.querySelectorAll('*')) { if (all.length >= 20000) return; all.push(e); if (e.shadowRoot) into(e.shadowRoot); } }; into(document);
/* The part of a box that is on the screen and isn't cut away by what it sits in. */
const cut = (r, el) => { let l = Math.max(0, r.left), t = Math.max(0, r.top), x = Math.min(W, r.right), y = Math.min(H, r.bottom); for (let e = parentOf(el); e && e !== document.body && e !== document.documentElement; e = parentOf(e)) { const s = getComputedStyle(e); if (s.overflowX !== 'visible' || s.overflowY !== 'visible' || (s.clipPath && s.clipPath !== 'none')) { const p = e.getBoundingClientRect(); l = Math.max(l, p.left); t = Math.max(t, p.top); x = Math.min(x, p.right); y = Math.min(y, p.bottom); } if (s.position === 'fixed') break; } return x - l >= 3 && y - t >= 3 ? [l, t, x - l, y - t] : null; };
/* Nothing else lies over it, at its middle or near one of its ends. */
const onTop = (el, [x, y, w, h]) => [[.5, .5], [.15, .5], [.85, .5], [.5, .2], [.5, .8]].some(([a, b]) => { const e = under(x + w * a, y + h * b); return e && (holds(el, e) || holds(e, el)); });
const own = el => Array.from(el.childNodes).find(n => n.nodeType === 3 && n.data.trim().length > 0), letters = el => { if (own(el)) return el; for (const e of el.querySelectorAll('*')) if (own(e) && visible(e)) return e; return null; }, range = document.createRange();
const add = (el, kind, say, r) => { const at = cut(r, el); if (!at || !onTop(el, at)) return; const t = {text: say.slice(0, 200), kind, at}, field = kind === 'field', from = field ? el : kind === 'image' ? null : letters(el);
  if (from) { const s = getComputedStyle(from); t.size = Math.round(parseFloat(s.fontSize) * 10) / 10; const n = !field && own(from);
    if (n && !up(from, '[disabled],[aria-disabled=true],[aria-hidden=true]')) { range.selectNodeContents(n); const q = range.getClientRects()[0], whole = cut(range.getBoundingClientRect(), from), clip = s.webkitBackgroundClip || s.backgroundClip; let see = 1, plain = clip !== 'text' && s.textShadow === 'none'; for (let p = from; p; p = parentOf(p)) { const o = getComputedStyle(p); see *= +o.opacity; if (o.filter !== 'none' || o.mixBlendMode !== 'normal') plain = false; }
      if (plain && whole && q && q.width >= 6 && q.height >= 6) { const e = under(q.left + q.width / 2, q.top + q.height / 2); if (e && holds(from, e)) { const c = rgb(s.webkitTextFillColor || s.color); t.ink = {at: whole, c: c.slice(0, 3), a: c[3] / 255 * see}; } } } }
  out.push(t); };
for (const el of all) { if (out.length >= 1000) break; if (/^(script|style|noscript|template|option|optgroup)$/i.test(el.tagName) || !visible(el)) continue; const r = el.getBoundingClientRect();
  if (r.bottom <= 0 || r.top >= H || r.right <= 0 || r.left >= W) continue;
  if (el.matches(FIELD)) add(el, 'field', nameOf(el), r);
  else if (el.matches(BUTTON) || el.matches(LINK)) { if (!up(parentOf(el), BUTTON + ',' + LINK)) add(el, el.matches(LINK) && !el.matches(BUTTON) ? 'link' : 'button', nameOf(el), r); }
  else if (/^(img|video|canvas)$/i.test(el.tagName) || el.getAttribute('role') === 'img' || (el.tagName.toLowerCase() === 'svg' && r.width >= 40 && r.height >= 40)) { if (r.width >= 16 && r.height >= 16) add(el, 'image', norm(el.getAttribute('alt') || el.getAttribute('aria-label')), r); }
  else if (own(el) && !up(el, BUTTON + ',' + LINK + ',' + FIELD + ',svg')) { const say = norm(el.innerText); let over = el.parentElement, had = false; for (let n = 0; over && n < 6; n++, over = over.parentElement) if (text.has(over)) { had = getComputedStyle(el).display.startsWith('inline'); break; }
    if (say.length < 2 || had) continue; text.add(el); range.selectNodeContents(el); add(el, 'text', say, range.getBoundingClientRect()); } }
return out;`}`;

const rect = (v: unknown): Rect | null => (Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === "number" && Number.isFinite(n)) ? (v as Rect) : null);
/** What a page said of itself, each part only when it makes sense. */
function read(said: unknown): Raw[] {
  return (Array.isArray(said) ? said.slice(0, 1000) : []).flatMap((x: Partial<Raw> | null): Raw[] => {
    const at = rect(x?.at);
    if (!x || !at || !KINDS.includes(x.kind!) || typeof x.text !== "string") return [];
    const { size, ink } = x, where = rect(ink?.at), color = Array.isArray(ink?.c) && ink.c.length === 3 && ink.c.every((n) => Number.isInteger(n) && n >= 0 && n <= 255), clear = typeof ink?.a === "number" && ink.a >= 0 && ink.a <= 1;
    return [{ text: x.text, kind: x.kind!, at, ...(typeof size === "number" && size > 0 && size < 2000 ? { size } : {}), ...(where && color && clear ? { ink: { at: where, c: ink!.c, a: ink!.a } } : {}) }];
  });
}
/** Every so many points of a text are looked at, up to this many. */
const POINTS = 1500;
/** How far apart the contrast at two points of one text may be, for it to count as one number. */
const EVEN = 1.08;
/** The contrast of letters against what is behind them, to one decimal and never rounded up, so that one that fails never reads as one that passes. Nothing when it isn't the same everywhere. */
function contrastOf({ at: [x, y, w, h], c, a }: NonNullable<Raw["ink"]>, { data, info }: { data: Buffer; info: { width: number; height: number; channels: number } }): number | undefined {
  const left = Math.max(0, Math.round(x)), top = Math.max(0, Math.round(y)), right = Math.min(info.width, x + w), bottom = Math.min(info.height, y + h), step = Math.max(1, Math.ceil(Math.sqrt(((right - left) * (bottom - top)) / 6 / POINTS)) || 1);
  let least = Infinity, most = 0;
  for (let q = top; q < bottom; q += 2 * step) for (let p = left; p < right; p += 3 * step) {
    const n = (q * info.width + p) * info.channels, behind = [data[n]!, data[n + 1]!, data[n + 2]!] as const, ink = c.map((v, k) => Math.round(v * a + behind[k]! * (1 - a))) as [number, number, number], one = lum(...ink), two = lum(...behind), ratio = (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
    least = Math.min(least, ratio); most = Math.max(most, ratio);
  }
  return Number.isFinite(least) && most / least <= EVEN ? Math.floor(least * 10 + 1e-6) / 10 : undefined;
}
/** What is kept when there is more than one picture may have: what can be pressed or filled in, then pictures, then words by the size of their letters. */
const weight = (t: Raw) => (t.kind === "text" ? (t.size ?? 0) : t.kind === "image" ? 2000 : 3000);
/** The size of a picture of this browser's, in its own pixels. */
export const pictureSizeOf = (b: Pick<CloudBrowser, "device">) => { const { width, height } = viewport(b.device), scale = imageScale(b.device); return { width: Math.round(width * scale), height: Math.round(height * scale) }; };
/** What stands on the screen now. Call it right after its picture was taken. */
export async function thingsOn(b: CloudBrowser): Promise<Thing[]> {
  const first = read(await b.run<unknown>(THINGS)), { width, height } = viewport(b.device), share = (n: number, of: number) => Math.round(Math.min(1, Math.max(0, n / of)) * 1e4) / 1e4;
  let bare: { data: Buffer; info: { width: number; height: number; channels: number } } | null = null, still: Set<string> | null = null;
  if (first.some((t) => t.ink)) try {
    let png: Buffer;
    try { await b.run(craftScripts.letters, { hide: true }); await new Promise((go) => setTimeout(go, 60)); png = await b.tab.screenshot({ scale: "css", type: "png", timeout: 8000 }); }
    // The letters fade back in on a page that lets colors fade, and the next picture mustn't show them on their way.
    finally { await b.run(craftScripts.letters, { hide: false }); await b.run(FADES); }
    bare = await sharp(png).flatten({ background: "#fff" }).toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
    // Whatever has moved or changed meanwhile was measured against the wrong place.
    still = new Set(read(await b.run<unknown>(THINGS)).map((t) => JSON.stringify([t.text, t.at, t.ink])));
  } catch { if (b.crashed || b.died) return []; bare = null; }
  const kept = first.length > MOST_THINGS ? new Set([...first].sort((x, y) => weight(y) - weight(x)).slice(0, MOST_THINGS)) : new Set(first);
  return [...kept].sort((x, y) => x.at[1] - y.at[1] || x.at[0] - y.at[0]).map((t): Thing => {
    const [x, y, w, h] = t.at, contrast = bare && t.ink && still?.has(JSON.stringify([t.text, t.at, t.ink])) ? contrastOf(t.ink, bare) : undefined, left = share(x, width), top = share(y, height);
    return { text: cutUnits(t.text.replace(/\s+/g, " ").trim(), THING_LETTERS).trim(), kind: t.kind as Thing["kind"], box: { x: left, y: top, w: Math.min(share(w, width), Math.round((1 - left) * 1e4) / 1e4), h: Math.min(share(h, height), Math.round((1 - top) * 1e4) / 1e4) }, ...(t.size === undefined ? {} : { size: Math.round(t.size * 10) / 10 }), ...(contrast === undefined ? {} : { contrast }) };
  });
}
