// The first look of a test of writing, video or sound: the title and cover among seven made-up others, in six orders, so nobody's place in the picture decides. Drawn in the person's own browser.
// The others come from neighbors.json, whose titles are invented. Their covers are drawn from shapes and colours, and so is the tested one's when it has none, so all look equally finished.
import { fnv1a, type WritingForm } from "@climbos/engine";
import type { MediaForm } from "./media-words";
import { lookFile, ORDERS } from "./writing-words";

export type Neighbor = { title: string; line: string };
export type Neighbors = Record<string, Neighbor[]>;
/** How a form is met: books on a table, posters on a wall, videos, episodes or songs in a list, or headlines in a list. */
export type Look = "books" | "posters" | "videos" | "episodes" | "songs" | "headlines";
const LOOKS: Record<WritingForm | MediaForm, Look | null> = { novel: "books", shortStory: "books", children: "books", film: "posters", tv: "posters", stage: "posters", video: "videos", podcast: "episodes", /* Nobody picks an ad. */ ad: null, article: "headlines", essay: "headlines", post: "headlines",
  youtube: "videos", /* It starts by itself. */ short: null, /* It was sent to them, or stood on a page. */ other: null, vocals: "songs", instrumental: "songs", episode: "episodes", chapter: "books", /* Nobody picks these either. */ jingle: null, voiceover: null };
export const lookOf = (form: string): Look | null => LOOKS[form as keyof typeof LOOKS] ?? null;

/** The genres a form offers. `id` is their list in neighbors.json, and `title` is what readers are told, such as “It was among the books under Romance”. The last is used when none is chosen. */
type Genre = { id: string; title: string };
const BOOKS: Genre[] = [{ id: "book/crime", title: "Crime and thriller" }, { id: "book/romance", title: "Romance" }, { id: "book/fantasy", title: "Fantasy and science fiction" }, { id: "book/historical", title: "Historical fiction" }, { id: "book/general", title: "General fiction" }];
const SCREEN: Genre[] = [{ id: "screen/thriller", title: "Thriller" }, { id: "screen/comedy", title: "Comedy" }, { id: "screen/fantastic", title: "Fantasy and science fiction" }, { id: "screen/drama", title: "Drama" }];
const TALK: Genre[] = [{ id: "talk/howto", title: "How-to" }, { id: "talk/work", title: "Work and money" }, { id: "talk/science", title: "Science and nature" }, { id: "talk/stories", title: "People and stories" }];
const READ: Genre[] = [{ id: "read/work", title: "Work and money" }, { id: "read/living", title: "Health and living" }, { id: "read/technology", title: "Science and technology" }, { id: "read/culture", title: "Culture and opinion" }];
/** Of a song it is what the playlist is for. */
const SONGS: Genre[] = [{ id: "song/quiet", title: "A quiet evening" }, { id: "song/focus", title: "Working or studying" }, { id: "song/party", title: "A party" }, { id: "song/road", title: "A long drive" }];
const CHILDREN: Genre[] = [{ id: "book/children", title: "Children’s books" }];
const GENRES: Record<Look, Genre[]> = { books: BOOKS, posters: SCREEN, videos: TALK, episodes: TALK, songs: SONGS, headlines: READ };
export const genresOf = (form: string): Genre[] => { const look = lookOf(form); return form === "children" ? CHILDREN : look ? GENRES[look] : []; };

/** How many others there are. */
export const OTHERS = 7;
/** Steady choices from a number: the same one gives the same row each time. */
function dice(seed: number) { let n = seed >>> 0; return () => { n = (n + 0x6d2b79f5) >>> 0; let t = n; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; }; }
function shuffled<T>(all: readonly T[], roll: () => number): T[] { const out = [...all]; for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(roll() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; } return out; }
const same = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Seven others of the chosen genre. `seed` stays the same for a team, so its versions and its next test of this kind are met among the same ones. */
export function othersFor(all: Neighbors, form: string, genre: string | undefined, seed: number, title: string): Neighbor[] {
  const offered = genresOf(form), id = (offered.find((g) => g.title === genre) ?? offered.at(-1))?.id, list = (id && all[id]) || [];
  return shuffled(list, dice(fnv1a(`${id}${seed}`))).filter((n) => same(n.title) !== same(title)).slice(0, OTHERS);
}
/** The six orders. Each is who stands in the eight places, with 0 for the tested one, which is three times in the upper half and three times in the lower. */
export function ordersOf(seed: number): number[][] {
  const roll = dice(seed), upper = shuffled([0, 1, 2, 3], roll).slice(0, ORDERS / 2), lower = shuffled([4, 5, 6, 7], roll).slice(0, ORDERS / 2), others = shuffled(Array.from({ length: OTHERS }, (_, i) => i + 1), roll);
  return upper.flatMap((at, i) => [at, lower[i]!]).map((at, k) => { const row = others.map((_, i) => others[(i + k) % OTHERS]!); row.splice(at, 0, 0); return row; });
}

const words = new Intl.Segmenter(undefined, { granularity: "word" }), letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** A text in lines no wider than `width`. Where there are more than `most`, the last one ends in “…” and `whole` is false. `broken`: a word was wider than a line and goes on in the next. */
export function wrapped(measure: (s: string) => number, text: string, width: number, most: number): { lines: string[]; whole: boolean; broken: boolean } {
  const lines: string[] = [];
  let line = "", broken = false;
  const put = (bit: string) => { if (!line.trim() || measure((line + bit).trimEnd()) <= width) line += bit; else { lines.push(line.trimEnd()); line = bit.trimStart(); } };
  for (const { segment } of words.segment(text.replace(/\s+/g, " ").trim())) {
    // A sign that ends a word stays with it.
    if (/^\p{P}$/u.test(segment) && line && !/\s$/.test(line)) line += segment;
    else if (measure(segment) <= width) put(segment);
    else { broken = true; for (const l of letters.segment(segment)) put(l.segment); }
  }
  if (line.trim()) lines.push(line.trimEnd());
  if (lines.length <= most) return { lines, whole: true, broken };
  let kept = [...letters.segment(lines[most - 1]!)].map((l) => l.segment);
  while (kept.length > 1 && measure(`${kept.join("").trimEnd()}…`) > width) kept = kept.slice(0, -1);
  return { lines: [...lines.slice(0, most - 1), `${kept.join("").trimEnd()}…`], whole: false, broken };
}

// ---- Drawing

type Ctx = CanvasRenderingContext2D;
type Box = { x: number; y: number; w: number; h: number };
export type Cover = CanvasImageSource & { width: number; height: number };
/** What stands in one place. A made-up one has no picture. */
type Thing = { title: string; line?: string; cover?: Cover };
const SERIF = "Georgia, 'Times New Roman', 'Noto Serif', serif", SANS = "'Helvetica Neue', Helvetica, Arial, 'Noto Sans', sans-serif";
/** Background, two shapes and the title, for a cover. */
type Palette = [string, string, string, string];
const PALETTES: Palette[] = [
  ["#1f3a4d", "#e08e45", "#f4d9a8", "#fff8ea"], ["#f3e6d0", "#b8432f", "#2f4858", "#2b2320"], ["#26352b", "#7fa66a", "#d9c27a", "#f7f3e3"], ["#e9c9bd", "#8c2f45", "#f7efe7", "#3a1622"], ["#2b2440", "#8f6bb3", "#f0b86c", "#f8f2ff"], ["#d7e3e6", "#3c6e80", "#e2a33f", "#17303a"],
  ["#5a1f24", "#d98b5f", "#f2d6b3", "#fff3e4"], ["#f6dd92", "#d1642c", "#355c55", "#2d2410"], ["#17242e", "#5a8fa3", "#c4503c", "#eef4f5"], ["#c9d6b8", "#4d6b3c", "#f4f0dc", "#22301a"], ["#3c3a36", "#c9a45c", "#8a8478", "#faf5e8"], ["#e6e0ee", "#5d4a86", "#e07a6a", "#241a3d"],
];
const BRIGHT: Palette[] = [["#ffd45e", "#e9573f", "#3b8fb5", "#3a2512"], ["#a9dcef", "#f28c38", "#fff6d8", "#17394a"], ["#c5e39a", "#e46a7c", "#fff9e0", "#24401b"], ["#f7b7c3", "#4c78b0", "#fff3d6", "#4a1a2c"], ["#29406e", "#f6c445", "#e98a9b", "#fffbe8"], ["#fbe3c0", "#3f9a86", "#e8693f", "#3b2a18"]];

/** One of eight simple pictures. What is drawn and in which colours comes from the title alone. */
function art(c: Ctx, b: Box, title: string, bright: boolean): Palette {
  const roll = dice(fnv1a(title)), set = bright ? BRIGHT : PALETTES, p = set[Math.floor(roll() * set.length)]!, { x, y, w, h } = b, s = Math.min(w, h), pick = Math.floor(roll() * 8), low = y + h;
  const disc = (cx: number, cy: number, r: number, fill: string) => { c.fillStyle = fill; c.beginPath(); c.arc(cx, cy, r, 0, 7); c.fill(); };
  c.save();
  c.beginPath(); c.rect(x, y, w, h); c.clip();
  c.fillStyle = p[0]; c.fillRect(x, y, w, h);
  if (pick === 0) { // Hills under a sun
    disc(x + w * (0.3 + roll() * 0.4), low - h * 0.42, s * 0.2, p[2]);
    for (let i = 0; i < 3; i++) {
      c.fillStyle = i === 1 ? p[0] : p[1]; c.globalAlpha = 1 - i * 0.12;
      c.beginPath(); c.moveTo(x, low); c.lineTo(x, low - h * (0.32 - i * 0.09));
      c.bezierCurveTo(x + w * 0.3, low - h * (0.45 - i * 0.12 + roll() * 0.1), x + w * 0.6, low - h * (0.12 + roll() * 0.1), x + w, low - h * (0.3 - i * 0.08));
      c.lineTo(x + w, low); c.fill();
    }
  } else if (pick === 1) { // Rings
    c.lineWidth = s * 0.045;
    for (let i = 5; i > 0; i--) { c.strokeStyle = i % 2 ? p[1] : p[2]; c.beginPath(); c.arc(x + w * 0.5, low - h * 0.24, s * 0.085 * i, 0, 7); c.stroke(); }
  } else if (pick === 2) { // A lit window
    const ww = w * 0.46, hh = h * 0.36, wx = x + (w - ww) / 2, wy = low - hh - h * 0.08;
    c.fillStyle = p[1]; c.fillRect(wx, wy, ww, hh); c.fillStyle = p[2];
    for (let i = 0; i < 4; i++) c.fillRect(wx + ww * (0.08 + 0.47 * (i % 2)), wy + hh * (0.07 + 0.46 * (i >> 1)), ww * 0.37, hh * 0.39);
  } else if (pick === 3) { // Leaves on a stem
    c.strokeStyle = p[2]; c.lineWidth = s * 0.02; c.beginPath(); c.moveTo(x + w / 2, low); c.lineTo(x + w / 2, low - h * 0.42); c.stroke();
    for (let i = 0; i < 6; i++) { const side = i % 2 ? 1 : -1; c.fillStyle = i % 3 ? p[1] : p[2]; c.beginPath(); c.ellipse(x + w / 2 + side * s * 0.16, low - h * (0.08 + i * 0.062), s * 0.17, s * 0.06, side * -0.5, 0, 7); c.fill(); }
  } else if (pick === 4) { // Waves
    for (let i = 0; i < 5; i++) {
      const top = low - h * (0.4 - i * 0.08);
      c.fillStyle = i % 2 ? p[2] : p[1]; c.beginPath(); c.moveTo(x, low); c.lineTo(x, top);
      for (let k = 0; k < 4; k++) c.quadraticCurveTo(x + (w * (k + 0.5)) / 4, top + (k % 2 ? 1 : -1) * h * 0.045, x + (w * (k + 1)) / 4, top);
      c.lineTo(x + w, low); c.fill();
    }
  } else if (pick === 5) { // Houses
    for (let i = 0; i < 5; i++) {
      const ww = w / 5, hh = h * (0.18 + roll() * 0.2), hx = x + i * ww;
      c.fillStyle = i % 2 ? p[1] : p[2]; c.fillRect(hx, low - hh, ww + 1, hh);
      c.beginPath(); c.moveTo(hx, low - hh + 1); c.lineTo(hx + ww / 2, low - hh - ww * 0.55); c.lineTo(hx + ww + 1, low - hh + 1); c.fill();
      c.fillStyle = p[0]; c.fillRect(hx + ww * 0.36, low - hh * 0.72, ww * 0.28, ww * 0.34);
    }
  } else if (pick === 6) { // A path to a moon
    disc(x + w * 0.68, low - h * 0.36, s * 0.13, p[2]);
    c.fillStyle = p[1]; c.beginPath(); c.moveTo(x + w * 0.1, low); c.bezierCurveTo(x + w * 0.9, low - h * 0.1, x + w * 0.1, low - h * 0.2, x + w * 0.6, low - h * 0.3); c.bezierCurveTo(x + w * 0.3, low - h * 0.18, x + w * 1.1, low - h * 0.12, x + w * 0.62, low); c.fill();
  } else { // Birds over the ground
    c.fillStyle = p[1]; c.fillRect(x, low - h * 0.16, w, h * 0.16); c.strokeStyle = p[2]; c.lineWidth = s * 0.022; c.lineCap = "round";
    for (let i = 0; i < 5; i++) { const bx = x + w * (0.16 + 0.17 * i), by = low - h * (0.26 + roll() * 0.16), r = s * 0.06; for (const side of [-1, 1]) { c.beginPath(); c.arc(bx + side * r, by, r, Math.PI * 1.08, Math.PI * 1.92); c.stroke(); } }
  }
  c.restore();
  return p;
}
const RTL = /^[^\p{L}]*[\p{sc=Arabic}\p{sc=Hebrew}\p{sc=Syriac}\p{sc=Thaana}]/u;
/** Writes a text from the top of a place, smaller when it has to be, and gives where it ends. */
function write(c: Ctx, text: string, b: Box, o: { size: number; least?: number; most: number; font: string; color: string; bold?: boolean; center?: boolean; space?: number }): number {
  let size = o.size, got: ReturnType<typeof wrapped>;
  for (;;) { c.font = `${o.bold ? "700 " : ""}${size}px ${o.font}`; got = wrapped((s) => c.measureText(s).width, text, b.w, o.most); if ((got.whole && !got.broken) || size <= (o.least ?? o.size)) break; size -= 1; }
  const rtl = RTL.test(text), step = size * (o.space ?? 1.22);
  c.fillStyle = o.color; c.textBaseline = "alphabetic"; c.direction = rtl ? "rtl" : "ltr"; c.textAlign = o.center ? "center" : rtl ? "right" : "left";
  got.lines.forEach((l, i) => c.fillText(l, o.center ? b.x + b.w / 2 : rtl ? b.x + b.w : b.x, b.y + size + i * step));
  return b.y + got.lines.length * step;
}
/** The person's own picture, filling its place from the middle. */
function photo(c: Ctx, cover: Cover, { x, y, w, h }: Box) {
  const by = Math.max(w / cover.width, h / cover.height), sw = w / by, sh = h / by;
  c.drawImage(cover, (cover.width - sw) / 2, (cover.height - sh) / 2, sw, sh, x, y, w, h);
}
/** A cover or a poster with its title on it. A video or an episode has its title beside the picture. */
function face(c: Ctx, t: Thing, b: Box, look: Look, bright: boolean) {
  if (t.cover) return photo(c, t.cover, b);
  const p = art(c, b, t.title, bright), pad = b.w * 0.1;
  if (look === "books" || look === "posters") write(c, t.title, { x: b.x + pad, y: b.y + b.h * 0.08, w: b.w - 2 * pad, h: b.h * 0.45 }, { size: Math.round(b.w * 0.125), least: 12, most: 5, font: look === "posters" ? SANS : SERIF, color: p[3], bold: true, center: true, space: 1.12 });
}

/** The picture's size. Claude takes about 1,500 tokens for it, which the estimate counts on. */
const WIDTH = 1200, HEIGHT = 960;
/** Two rows of four covers with their name under them. The line stays out for all when the tested one has none, or it would be the odd one out. */
function table(c: Ctx, all: Thing[], look: Look, lines: boolean, bright: boolean) {
  const books = look === "books", cell = WIDTH / 4, w = 200, h = 292, under = lines ? 128 : 62, gap = (HEIGHT - 2 * (h + under)) / 3;
  c.fillStyle = books ? "#e8dcc9" : "#23262b"; c.fillRect(0, 0, WIDTH, HEIGHT);
  all.forEach((t, i) => {
    const b = { x: (i % 4) * cell + (cell - w) / 2, y: gap + (i >> 2) * (h + under + gap), w, h };
    c.save(); c.shadowColor = "rgba(0,0,0,.35)"; c.shadowBlur = 14; c.shadowOffsetY = 6; c.fillStyle = "#888"; c.fillRect(b.x, b.y, w, h); c.restore();
    face(c, t, b, look, bright);
    const at = { x: b.x - 28, y: b.y + h + 12, w: w + 56, h: under }, end = write(c, t.title, at, { size: 20, least: 16, most: 2, font: SANS, color: books ? "#2b2320" : "#f5f5f3", bold: true, center: true });
    if (lines && t.line) write(c, t.line, { ...at, y: end + 4 }, { size: 16, most: 3, font: SANS, color: books ? "#5c5046" : "#c0c4c9", center: true });
  });
}
/** Eight rows under each other: videos, episodes and songs with their picture, or headlines alone. */
function list(c: Ctx, all: Thing[], look: Look, lines: boolean) {
  const row = HEIGHT / 8, pic = look === "videos" ? 178 : look === "episodes" || look === "songs" ? 100 : 0, x = 60 + (pic ? pic + 26 : 0), w = WIDTH - 60 - x;
  c.fillStyle = "#ffffff"; c.fillRect(0, 0, WIDTH, HEIGHT);
  all.forEach((t, i) => {
    const y = i * row, two = lines && Boolean(t.line);
    if (i) { c.fillStyle = "#e4e4e0"; c.fillRect(60, y, WIDTH - 120, 1); }
    if (pic) { const b = { x: 60, y: y + 10, w: pic, h: 100 }; c.save(); c.beginPath(); c.roundRect(b.x, b.y, b.w, b.h, 8); c.clip(); face(c, t, b, look, false); c.restore(); }
    const end = write(c, t.title, { x, y: y + (two ? 26 : 40), w, h: row }, { size: pic ? 25 : 28, least: 18, most: two ? 1 : 2, font: pic ? SANS : SERIF, color: "#1d1d1b", bold: true });
    if (two) write(c, t.line!, { x, y: end + 5, w, h: 40 }, { size: 19, most: 1, font: SANS, color: "#5f5f5a" });
  });
}

export type Shown = { title: string; line?: string; cover?: Cover };
/** Draws the look in all six orders, or in the first few. Gives each picture as a file, and the place the tested one has in it, counted from 1. Nothing without a title, or for a form nobody picks. */
export async function drawLook(form: string, shown: Shown, { genre, seed, most = ORDERS }: { genre?: string; seed: number; most?: number }): Promise<{ file: File; place: number }[]> {
  const look = lookOf(form), title = shown.title.trim(), line = shown.line?.trim();
  if (!look || !title) return [];
  // Loaded only now, so a page that shows no first look doesn't carry two hundred titles.
  const all = (await import("@climbos/engine/shared/neighbors.json")).default as Neighbors, things: Thing[] = [{ title, line, cover: shown.cover }, ...othersFor(all, form, genre, seed, title)], out: { file: File; place: number }[] = [];
  for (const [n, order] of ordersOf(seed).slice(0, most).entries()) {
    const canvas = document.createElement("canvas"), here = order.map((i) => things[i]!);
    canvas.width = WIDTH; canvas.height = HEIGHT;
    const c = canvas.getContext("2d");
    if (!c) throw new Error("This browser can’t draw the first look, so use another one.");
    c.imageSmoothingQuality = "high";
    if (look === "books" || look === "posters") table(c, here, look, Boolean(line), form === "children"); else list(c, here, look, Boolean(line));
    out.push({ file: new File([await jpeg(canvas, "The first look couldn’t be drawn. Try again.")], lookFile(n), { type: "image/jpeg" }), place: order.indexOf(0) + 1 });
  }
  return out;
}
async function jpeg(canvas: HTMLCanvasElement, wrong: string): Promise<Blob> {
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.88));
  if (!blob) throw new Error(wrong);
  return blob;
}

/** The longest side a cover keeps. A larger one only takes longer to send. */
const COVER_SIDE = 900, CANT = "This picture can’t be opened, so try another one.";
/** Opens the picture someone chose as a cover and makes it a small JPEG. Refuses what can't be shown, in one sentence. */
export async function readCover(file: File): Promise<Blob> {
  if (/^image\/hei[cf]/.test(file.type) || /\.hei[cf]$/i.test(file.name)) throw new Error("This is a HEIC photo, so save it as a JPEG and add that.");
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error("Use a PNG, JPEG, WebP or GIF picture.");
  if (file.size > 25 * 1024 * 1024) throw new Error("This picture is over 25 MB, so save a smaller one.");
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error(CANT); });
  const by = Math.min(1, COVER_SIDE / Math.max(bitmap.width, bitmap.height)), canvas = document.createElement("canvas"), c = canvas.getContext("2d")!;
  canvas.width = Math.max(1, Math.round(bitmap.width * by)); canvas.height = Math.max(1, Math.round(bitmap.height * by));
  // A picture with holes in it gets paper behind it, not black.
  c.fillStyle = "#fff"; c.fillRect(0, 0, canvas.width, canvas.height);
  c.imageSmoothingQuality = "high"; c.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return await jpeg(canvas, CANT);
}
