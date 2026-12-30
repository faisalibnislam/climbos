// Draws the grainy, terraced hillsides behind the public site, its share pictures and its emails. The rounded steps are the ones in our logo.
//   node --import tsx sample/terraces.ts          → apps/web/public/site/hills/ and apps/web/public/email/
// Every shape is lit from the top left, and the light is laid down as single dots, so there is no smooth gradient anywhere.
import { mkdir } from "node:fs/promises";
import sharp, { type Sharp } from "sharp";

export type Point = [number, number];
type Rgb = [number, number, number];
const rgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
/** Steps through these corners, going across and then up, each corner rounded. It closes along the bottom of the sheet. */
export function stairs(points: Point[], r: number, floor: number): string {
  const line: Point[] = [];
  points.forEach(([x, y], n) => { if (n) line.push([x, points[n - 1]![1]]); line.push([x, y]); });
  const way = line.filter((p, n) => !n || p[0] !== line[n - 1]![0] || p[1] !== line[n - 1]![1]);
  let d = `M${way[0]![0]} ${floor}L${way[0]![0]} ${way[0]![1]}`;
  for (let n = 1; n < way.length - 1; n++) {
    const [a, b, c] = [way[n - 1]!, way[n]!, way[n + 1]!], cut = (p: Point, q: Point) => { const l = Math.hypot(q[0] - p[0], q[1] - p[1]), k = Math.min(r, l / 2) / l; return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k]; };
    const i = cut(b, a), o = cut(b, c); d += `L${i[0]} ${i[1]}Q${b[0]} ${b[1]} ${o[0]} ${o[1]}`;
  }
  const end = way.at(-1)!; return `${d}L${end[0]} ${end[1]}L${end[0]} ${floor}Z`;
}
type Layer = { d: string; base: string; light: string; /** How far the light reaches in, and how strong it is where it falls. */ reach: number; k?: number; /** Dots of a darker colour gathering away from the light. */ dark?: string; from?: Point };
type Sheet = { w: number; h: number; sky: [string, string]; sun?: { x: number; y: number; r: number; colour: string }; layers: Layer[]; seed?: number };

/** The sheet as one picture. `apart` gives a function each finished layer on a clear ground instead, the sky first, for pages that move them. */
export async function draw({ w, h, sky, sun, layers, seed = 7 }: Sheet, apart?: (n: number, picture: Sharp) => Promise<unknown>) {
  let s = seed; const rand = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const px = Buffer.alloc(w * h * 3), [top, low] = sky.map(rgb) as [Rgb, Rgb], put = (i: number, c: Rgb) => { px[i * 3] = c[0]; px[i * 3 + 1] = c[1]; px[i * 3 + 2] = c[2]; }, glow = sun ? rgb(sun.colour) : top;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) { const t = (y / h) ** 1.4; put(i, sun && rand() < Math.max(0, 1 - Math.hypot(x - sun.x, y - sun.y) / sun.r) ** 1.5 ? glow : rand() < t ? low : top); }
  // The hills hide the lower part of the sky, so it is left flat there and the file stays small.
  if (apart) { const seen = Buffer.from(px), from = Math.round(h * 0.74) * w; for (let i = from; i < w * h; i++) seen.set(top, i * 3); await apart(0, sharp(seen, { raw: { width: w, height: h, channels: 3 } })); }
  const mask = async (d: string, dx = 0, dy = 0, blur = 0) => { const p = sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%"/><path transform="translate(${dx} ${dy})" d="${d}" fill="#fff"/></svg>`)).greyscale(); return (blur ? p.blur(blur) : p).raw().toBuffer(); };
  for (const [n, l] of layers.entries()) {
    const [fx, fy] = l.from ?? [0.45, 1], [m, lit, shade] = await Promise.all([mask(l.d), mask(l.d, l.reach * fx, l.reach * fy, l.reach * 0.55), mask(l.d, -l.reach * 1.6, 0, l.reach * 0.9)]), base = rgb(l.base), light = rgb(l.light), dark = l.dark ? rgb(l.dark) : null, k = l.k ?? 1;
    for (let i = 0; i < w * h; i++) { if (m[i]! < 128) continue; const t = (1 - lit[i]! / 255) * k, u = dark ? (1 - shade[i]! / 255) * 0.8 : 0; put(i, rand() < t ? light : dark && rand() < u ? dark : base); }
    if (apart) { const own = Buffer.alloc(w * h * 4); for (let i = 0; i < w * h; i++) if (m[i]! >= 128) { own[i * 4] = px[i * 3]!; own[i * 4 + 1] = px[i * 3 + 1]!; own[i * 4 + 2] = px[i * 3 + 2]!; own[i * 4 + 3] = m[i]! > 250 ? 255 : m[i]!; } await apart(n + 1, sharp(own, { raw: { width: w, height: h, channels: 4 } })); }
  }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } });
}

const web = new URL("../../web/", import.meta.url), at = (p: string) => decodeURIComponent(new URL(p, web).pathname);
type Tone = { sky: [string, string]; sun: string; hills: [string, string, string?][] };
/** Our greens, a warm morning and a cool one from the app's own amber and blue, and night. Each hill: its colour, the light on it and its shade. */
export const TONES: Record<string, Tone> = {
  lime: { sky: ["#c3ef88", "#e9f9cf"], sun: "#fff6dc", hills: [["#b3e273", "#eef9dd"], ["#94c256", "#c3ef88", "#7dac42"], ["#5c7f33", "#94c256", "#4a6a29"], ["#2f3c29", "#698f35", "#1e2719"]] },
  dawn: { sky: ["#fde6d3", "#fff4e4"], sun: "#ffffff", hills: [["#f8cfa8", "#fff1de"], ["#efae78", "#fcd9b6", "#e2965a"], ["#94c256", "#d6ee9f", "#7dac42"], ["#4d6043", "#94c256", "#3a4a32"]] },
  mist: { sky: ["#dcecee", "#f3f9f9"], sun: "#ffffff", hills: [["#c3dde0", "#f3f9f9"], ["#93bfc4", "#d3e8ea", "#79abb1"], ["#5f959d", "#a9d0d4", "#4c8088"], ["#2f4f4a", "#6fa3a0", "#233d39"]] },
  night: { sky: ["#171f13", "#22301b"], sun: "#5c7f33", hills: [["#24321c", "#4a6a29"], ["#1e2a17", "#3c5724", "#172011"], ["#1a2414", "#33491f", "#141b0f"], ["#141b10", "#2b3d1c", "#10160c"]] },
};
/** Four hills behind each other on a sheet of any shape. `turn` makes each arrangement its own. */
export function hills(tone: string, w: number, h: number, turn: number, o: { from?: number; rise?: number; seed?: number } = {}): Sheet {
  const t = TONES[tone]!, layers = t.hills.map(([base, light, dark], n): Layer => {
    const steps = 4 + ((turn + n) % 3), y0 = h * ((o.from ?? 0.62) + n * 0.13), up = h * (o.rise ?? 0.5) * (1 - n * 0.1), pts: Point[] = [];
    for (let k = 0; k <= steps; k++) { const wob = Math.sin((turn * 7 + n * 3 + k) * 2.4) * 0.22; pts.push([k ? (w * (k + wob - 0.3)) / steps : -w * 0.05, y0 - (up * k) / steps]); }
    pts.push([w * 1.05, pts.at(-1)![1]]);
    const flip = (turn + n) % 2 && n < 2 ? pts.map(([x, y], k): Point => [w - pts[pts.length - 1 - k]![0], pts[Math.max(0, pts.length - 2 - k)]![1]]) : pts;
    return { d: stairs(flip, Math.min(w, h) * 0.07, h + 9), base, light, dark, reach: Math.min(w, h) * 0.13 };
  });
  return { w, h, sky: t.sky, sun: { x: w * (turn % 2 ? 0.72 : 0.26), y: h * 0.34, r: Math.min(w, h) * 0.75, colour: t.sun }, layers, seed: o.seed ?? turn + 1 };
}
const G = TONES.lime!.hills;
/** The hillside of the home page: the third hill is the one the visitors climb. */
export const climb = ({ w, h, steps }: { w: number; h: number; steps: Point[] }, tall: boolean): Sheet => {
  const r = tall ? 38 : 58, reach = tall ? 64 : 110;
  const far: Point[] = tall ? [[-40, 400], [130, 330], [330, 250], [540, 165], [700, 90], [840, 90]] : [[-60, 800], [200, 730], [560, 640], [900, 540], [1240, 420], [1500, 300], [1800, 230], [2060, 230]];
  const mid: Point[] = tall ? [[-40, 455], [170, 400], [375, 310], [575, 215], [760, 130], [840, 130]] : [[-60, 870], [480, 790], [980, 660], [1380, 500], [1720, 330], [2060, 330]];
  const near: Point[] = tall ? [[-40, 560], [260, 520], [470, 440], [660, 360], [840, 360]] : [[-60, 985], [700, 930], [1080, 800], [1450, 690], [1850, 610], [2060, 610]];
  return { w, h, sky: ["#c3ef88", "#d9f5ab"], sun: { x: w * (tall ? 0.24 : 0.56), y: h * (tall ? 0.4 : 0.3), r: h * 0.5, colour: "#fff6dc" }, seed: 5, layers: [
    { d: stairs(far, r * 0.8, h + 9), base: G[0]![0], light: G[0]![1], reach: reach * 0.9, k: 0.9 }, { d: stairs(mid, r * 0.9, h + 9), base: G[1]![0], light: G[1]![1], dark: G[1]![2], reach: reach * 0.9 },
    { d: stairs(steps, r, h + 9), base: G[2]![0], light: G[2]![1], dark: G[2]![2], reach }, { d: stairs(near, r, h + 9), base: G[3]![0], light: G[3]![1], dark: G[3]![2], reach } ] };
};
/** The last call. A hill in the footer's colour stands in front, so the page runs into the footer. */
const last = (w: number, h: number, turn: number): Sheet => { const s = hills("lime", w, h, turn, { from: 0.52, rise: 0.36 }); return { ...s, layers: [...s.layers, { d: stairs([[-60, h * 0.95], [w * 0.2, h * 0.9], [w * 0.46, h * 0.95], [w * 0.7, h * 0.88], [w + 60, h * 0.88]], 34, h + 9), base: "#171f13", light: "#33491f", reach: 46, k: 0.8 }] }; };

/** The same hills on a larger sheet, drawn anew dot by dot, for things that are printed or shown larger than a page. */
export const larger = (sheet: Sheet, k: number) => ({ ...sheet, w: Math.round(sheet.w * k), h: Math.round(sheet.h * k), sun: { ...sheet.sun!, x: sheet.sun!.x * k, y: sheet.sun!.y * k, r: sheet.sun!.r * k }, layers: sheet.layers.map((l) => ({ ...l, d: l.d.replace(/-?\d+(?:\.\d+)?/g, (n) => String(Number(n) * k)), reach: l.reach * k })) });

if (process.argv[1]?.endsWith("terraces.ts")) {
  const { CLIMB } = await import("../../web/src/site/home/climb.ts");
  await mkdir(at("public/site/hills/"), { recursive: true });
  const save = async (name: string, sheet: Sheet) => (await draw(sheet)).webp({ lossless: true, effort: 6 }).toFile(at(`public/site/hills/${name}.webp`));
  /** Each hill in a file of its own: name-0 is the sky. */
  const split = async (name: string, sheet: Sheet) => { await draw(sheet, (n, picture) => picture.webp({ lossless: true, effort: 6 }).toFile(at(`public/site/hills/${name}-${n}.webp`))); };
  await save("climb", climb(CLIMB.wide, false)); await split("climb", climb(CLIMB.wide, false)); await split("climb-tall", climb(CLIMB.tall, true));
  await split("close", last(1900, 760, 4)); await split("close-tall", last(800, 860, 5));
  for (const [n, tone] of ["lime", "dawn", "mist", "night"].entries()) await save(tone, hills(tone, 1400, 900, n + 2, { from: 0.6, rise: 0.5 }));
  await save("top", hills("lime", 1900, 420, 3, { from: 0.5, rise: 0.42 }));
  // The hillside beside the sign-in form, with a sun and clouds that can move.
  const { HILL } = await import("../../web/src/screens/sign-in-hill.ts"), clear = (name: string) => (n: number, picture: Sharp) => (n ? picture.webp({ lossless: true, effort: 6 }).toFile(at(`public/site/hills/${name}.webp`)) : Promise.resolve());
  await split("signin", { w: HILL.w, h: HILL.h, sky: ["#c3ef88", "#e4f7c4"], seed: 21, layers: [
    { d: stairs([[-60, 1010], [150, 930], [380, 850], [640, 740], [860, 620], [1080, 500], [1360, 500]], 48, HILL.h + 9), base: G[0]![0], light: G[0]![1], reach: 130, k: 0.95 },
    { d: stairs([[-60, 700], [60, 800], [260, 900], [520, 1000], [800, 1110], [1360, 1110]], 54, HILL.h + 9), base: "#a5d765", light: "#d3f3a3", dark: "#8fc24f", reach: 130 },
    { d: stairs(HILL.steps, 60, HILL.h + 9), base: G[2]![0], light: G[2]![1], dark: G[2]![2], reach: 130 },
    { d: stairs([[-60, 1450], [420, 1390], [760, 1270], [1060, 1130], [1360, 1130]], 62, HILL.h + 9), base: G[3]![0], light: G[3]![1], dark: G[3]![2], reach: 130 } ] });
  const pill = (x: number, y: number, w: number, h: number) => { const r = h / 2; return `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`; };
  await draw({ w: 460, h: 170, sky: ["#c3ef88", "#c3ef88"], layers: [{ d: pill(20, 88, 420, 62) + pill(96, 46, 250, 66) + pill(176, 12, 110, 60), base: "#d9f5ab", light: "#fbfff2", reach: 52 }] }, clear("cloud"));
  { const n = 720, px = Buffer.alloc(n * n * 4); let q = 11; const rnd = () => { q = (q * 48271) % 2147483647; return q / 2147483647; }; for (let i = 0; i < n * n; i++) if (rnd() < Math.max(0, 1 - Math.hypot((i % n) - n / 2, Math.floor(i / n) - n / 2) / (n / 2)) ** 1.35 * 1.25) px.set([255, 246, 220, 255], i * 4); await sharp(px, { raw: { width: n, height: n, channels: 4 } }).webp({ lossless: true, effort: 6 }).toFile(at("public/site/hills/sun.webp")); }
  // Small ones, one for each link in the menus.
  const small = ["lime", "dawn", "mist", "lime", "night", "dawn", "mist", "lime", "dawn", "mist", "lime", "night"];
  for (const [n, tone] of small.entries()) await save(`s${n + 1}`, hills(tone, 460, 270, n + 1, { from: 0.66, rise: 0.42, seed: n + 40 }));
  // The strips at the top of the emails. PNG, because Outlook shows nothing newer, with a small white object on each.
  await mkdir(at("public/email/"), { recursive: true });
  const c = (x: number, y: number, w: number, h: number, r = 18, f = "#fff") => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${f}"/>`, o = (x: number, y: number, r: number, f: string) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${f}"/>`, b = (x: number, y: number, w: number, f = "#dfe3d8", h = 12) => c(x, y, w, h, h / 2, f), I = "#1e2719", K = "#94c256", R = "#a12f4b";
  const MAIL: Record<string, [string, number, string]> = {
    key: ["lime", 4, c(420, 66, 360, 112, 22) + [0, 1, 2, 3, 4, 5].map((n) => o(470 + n * 52, 122, 11, n < 4 ? I : "#dfe3d8")).join("")],
    people: ["dawn", 1, [["#c3ef88", 430], ["#fcd9b6", 540], ["#d3e8ea", 650]].map(([f, x], n) => o(Number(x) + 30, 122, 58, "#fff") + `<clipPath id="p${n}">${o(Number(x) + 30, 122, 48, "#fff")}</clipPath><g clip-path="url(#p${n})">${o(Number(x) + 30, 122, 48, String(f))}${o(Number(x) + 30, 108, 18, I)}${o(Number(x) + 30, 176, 36, I)}</g>`).join("")],
    words: ["mist", 2, c(390, 52, 420, 110, 24) + `<path d="M440 150v44l44-40z" fill="#fff"/>` + b(424, 82, 330, I) + b(424, 112, 240)],
    drop: ["dawn", 3, c(410, 40, 380, 154, 22) + [96, 88, 92, 54].map((h, n) => c(440 + n * 82, 174 - h, 64, h, 10, n === 3 ? R : "#c3ef88")).join("")],
    week: ["lime", 5, c(400, 58, 400, 124, 22) + Array.from({ length: 7 }, (_, n) => o(442 + n * 53, 120, 19, n === 0 ? K : "#eef9dd")).join("") + `<path d="M434 121l6 6 11-13" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`],
    search: ["mist", 6, c(390, 78, 420, 84, 22) + `<circle cx="438" cy="117" r="14" fill="none" stroke="${I}" stroke-width="6"/><path d="M449 128l10 10" stroke="${I}" stroke-width="6" stroke-linecap="round"/>` + b(480, 114, 220) + c(740, 100, 48, 40, 12, "#c3ef88")],
    credit: ["dawn", 7, c(430, 44, 340, 150, 24) + c(430, 80, 340, 26, 0, I) + b(462, 134, 120) + b(462, 158, 70) + c(696, 134, 44, 32, 9, "#c3ef88")],
    watch: ["mist", 8, c(440, 40, 320, 150, 22) + `<path d="M490 116q110-92 220 0q-110 92-220 0z" fill="#eef4f4"/>` + o(600, 116, 34, "#5f959d") + o(600, 116, 15, I) + o(612, 104, 7, "#fff")],
  };
  for (const [name, [tone, turn, art]] of Object.entries(MAIL)) await sharp(await (await draw(hills(tone, 1200, 230, turn, { from: 0.66, rise: 0.5 }))).png().toBuffer()).composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="230"><filter id="s" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="9" stdDeviation="11" flood-color="${I}" flood-opacity=".25"/></filter><g filter="url(#s)">${art}</g></svg>`) }]).png({ palette: true, colours: 48, effort: 10 }).toFile(at(`public/email/${name}.png`));
  // The logo for emails, four times its size there, on a thin white edge. Nobody sees the edge on our light tops, but a mail app that turns those dark would leave black letters on black.
  const EDGE = 8, logo = await sharp(at("public/brand/climbos-logo.svg"), { density: 300 }).resize({ height: 104 }).extend({ top: EDGE, bottom: EDGE, left: EDGE, right: EDGE, background: "#0000" }).png().toBuffer(), { width, height } = await sharp(logo).metadata();
  const around = await sharp(logo).extractChannel("alpha").blur(1.6).toColourspace("b-w").raw().toBuffer(), white = Buffer.alloc(width! * height! * 4, 255);
  for (let n = 0; n < around.length; n++) white[n * 4 + 3] = Math.min(255, around[n]! * 3);
  await sharp(white, { raw: { width: width!, height: height!, channels: 4 } }).composite([{ input: logo }]).png().toFile(at("public/email/logo.png"));
  // The grain laid over flat colours: single dots, mostly clear.
  const size = 220; let s = 3; const rand = () => { s = (s * 48271) % 2147483647; return s / 2147483647; };
  for (const [name, light, dark] of [["grain", 58, 15], ["grain-soft", 0, 11], ["grain-dark", 20, 0]] as const) {
    const dots = Buffer.alloc(size * size * 4);
    for (let i = 0; i < size * size; i++) { const r = rand(); if (r < 0.1 && light) dots.set([255, 255, 255, light], i * 4); else if (r > 0.88 && dark) dots.set([20, 32, 20, dark], i * 4); }
    await sharp(dots, { raw: { width: size, height: size, channels: 4 } }).png({ palette: true, colours: 4 }).toFile(at(`public/site/hills/${name}.png`));
  }
}
