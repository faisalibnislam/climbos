// A shelf with no name: an app store's results or a video app's suggestions, each item's own pages, and where their buttons end.
// The tested item goes through the same code as the others, so nothing but its address and what is in it tells them apart.
import { cutText, graphemes, MOST_SHOTS, readClip, readListing, SHELF, SHELF_OTHERS, type Device, type OtherItem, type Subject } from "@climbos/engine";
import { near } from "./board-bank.ts";
import { doc, pageFile } from "./doc.ts";
import { visible } from "./doc-files.ts";
import { DRAWINGS, pictureOf, TONES } from "./feed-art.ts";
import { clean, clock } from "./feed.ts";
import { hash, mulberry32 } from "./fillers.ts";
import { escape } from "./html.ts";
import type { Scene, SceneFile } from "./index.ts";
import { cueAt, cuesOf, framesOf, speechOf } from "./media.ts";
import { pictureSize, shown } from "./picture.ts";
import { shelfOf } from "./shelf-bank.ts";

const CSS = `body{background:#f4f5f7}
.bar{background:#fff;border-bottom:1px solid #dfe1e6}
.bar a{display:block;max-width:var(--wide);margin:0 auto;padding:12px 20px;font-size:15px;font-weight:600;text-decoration:none}
body{--wide:760px}
main{max-width:var(--wide);margin:0 auto;padding:24px 20px 48px}
h1{margin:0 0 4px;font-size:24px;line-height:1.25}
h2{margin:24px 0 8px;font-size:18px;line-height:1.3}
.count{margin:0 0 16px;color:#5c6068;font-size:15px}
.apps,.videos{list-style:none;margin:0;padding:0}
.apps li{margin:0 0 12px}
.row{position:relative;display:flex;align-items:center;gap:14px;padding:14px 16px;background:#fff;border:1px solid #dfe1e6;border-radius:10px}
.row>div{flex:1;min-width:0}
.row h2,.card h2{margin:0;color:#1d1f23;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.row p,.card p{margin:0;font-size:14px;color:#5c6068}
.row .line{font-size:15px;color:#1d1f23}
.row .price{flex:none;max-width:30%;font-weight:600;text-align:end}
/* The link is the name alone, which is what its heading reads, and it takes a click anywhere on its row. */
.name{color:inherit;text-decoration:none}
.name::after{content:'';position:absolute;inset:0;border-radius:10px}
.name:focus-visible{outline:2px solid transparent}
.name:focus-visible::after{outline:auto -webkit-focus-ring-color}
.icon{flex:none;width:64px;height:64px;border-radius:12px;object-fit:cover}
.videos{display:grid;grid-template-columns:minmax(0,1fr);gap:24px 20px;margin-top:16px}
.card{position:relative}
.card h2{margin-top:8px;font-size:16px}
.wide{position:relative;aspect-ratio:16/9;border-radius:10px;overflow:hidden;background:#dfe1e6}
.wide img{width:100%;height:100%;object-fit:cover}
.none{display:flex;align-items:center;justify-content:center;padding:12px;background:#dfe1e6;color:#4a4e55;font-size:14px;text-align:center;border-radius:10px}
.wide .none{height:100%;border-radius:0}
.long{position:absolute;right:8px;bottom:8px;padding:1px 6px;border-radius:4px;background:rgba(20,22,26,.85);color:#fff;font-size:13px;font-weight:600;font-variant-numeric:tabular-nums}
.own-item{padding:24px;background:#fff;border:1px solid #dfe1e6;border-radius:10px}
.top{display:flex;align-items:flex-start;gap:16px}
.top>div{flex:1;min-width:0}
.top p,.by{margin:0;color:#5c6068}
.top .sub{color:#1d1f23}
.own-item>.wide{margin-bottom:16px}
.go{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;margin:16px 0 0}
.go p{margin:0;font-weight:600}
.shots{display:flex;flex-wrap:wrap;gap:12px}
.shots img{width:auto;height:240px;max-width:100%;object-fit:contain;border-radius:10px;box-shadow:0 0 0 1px #dfe1e6}
.shots .none{width:111px;height:240px}
.stills{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:14px}
figure{margin:0}
figure img{border-radius:8px}
figure .none{min-height:84px}
figcaption{padding-top:6px;font-size:14px}
figcaption b{display:block;color:#5c6068;font-weight:400;font-variant-numeric:tabular-nums}
figcaption p{margin:0 0 4px}
.words p{margin:0 0 10px}
.big{margin:12px 0;max-height:680px;border-radius:10px;box-shadow:0 0 0 1px #dfe1e6}
.turn a{margin-right:16px;font-weight:600}
@media(max-width:480px){main{padding:16px 12px 32px}.bar a{padding:12px}.row{padding:12px;gap:12px}.own-item{padding:18px 14px}h1{font-size:21px}.icon{width:56px;height:56px}.shots img,.shots .none{height:180px}.shots .none{width:83px}}
@media(max-width:320px){.row{flex-wrap:wrap}.row>div{flex:1 1 120px}.row .price{max-width:100%;flex-basis:100%;text-align:start}}
`;
const GRID = "body{--wide:1160px}@media(min-width:900px){.videos{grid-template-columns:repeat(3,minmax(0,1fr))}}";

const p = (cls: string, words: string) => (visible(words) ? `<p class="${cls}" dir="auto">${escape(words)}</p>` : "");
/** At most `most` of the characters a person sees, ending on a whole word where one is near. */
function short(text: string, most: number): string {
  if (graphemes(text) <= most) return text;
  const room = cutText(text, most - 1), space = room.search(/\s\S*$/);
  return `${(space > room.length * 0.6 ? room.slice(0, space) : room).trimEnd().replace(/[,;:]$/, "")}…`;
}
const linesOf = (text: string) => clean(text).split("\n").map((l) => l.trim()).filter(visible);
const image = (src: string | null, alt: string, cls = "") => (src ? `<img${cls && ` class="${cls}"`} src="${src}" alt="${escape(alt)}" decoding="sync">` : `<div class="none">Picture not shown</div>`);

const LINE = 60, NAME = 40, LEAD = 170, TITLE = 100, PRICE = 30;
/** A description as its page shows it, or its start: the first 170 characters, of at most `most` lines. */
function wordsOf(text: string, more: string | null, most = Infinity): string {
  const all = linesOf(text), some = more ? linesOf(short(all.slice(0, most).join("\n"), LEAD)) : all, whole = some.join("\n") === all.join("\n");
  return `<div class="words">${some.map((l) => `<p dir="auto">${escape(l)}</p>`).join("")}${whole ? "" : `<a class="more" href="${more}">more</a>`}</div>`;
}
const isCut = (text: string, most = Infinity) => { const all = linesOf(text); return all.length > most || graphemes(all.join("\n")) > LEAD; };

const mixer = (seed: string) => {
  const rand = mulberry32(hash(seed));
  const between = (from: number, to: number) => from + Math.floor(rand() * (to - from + 1));
  const mixed = <T>(from: T[]): T[] => { const all = [...from]; for (let i = all.length - 1; i > 0; i--) { const j = between(0, i); [all[i], all[j]] = [all[j]!, all[i]!]; } return all; };
  return { between, mixed };
};
const PRICED = /(\d{1,3}(?:[., '’\u00a0\u202f]\d{2,3})*[., '’\u00a0\u202f]\d{3}|\d+)([.,]\d\d)?(?!\d)/g;
/** A price near this one, written the same way: its marks between the thousands and its decimals. One that ends in .99 still does. */
function like(price: string, by: number): string {
  if (![...price.matchAll(PRICED)].some(([, n, cents]) => cents || /\D/.test(n!))) return near(price, by);
  const rupees = /₹|\binr\b|\brs\b/i.test(price) ? "₹" : "";
  return price.replace(PRICED, (all, n: string, cents = "") => (/\D/.test(n) ? near(rupees + n, by).slice(rupees.length) + cents : cents ? `${Math.max(1, Math.round((Number(n) + 1) * by)) - 1}${cents}` : all));
}
/** What the other apps cost. All are free around a free one. Around one that costs money some do too, so its price isn't the only one. */
function pricesFor(own: string, seed: string): string[] {
  if (!/[1-9]/.test(own)) return Array<string>(SHELF_OTHERS).fill(own);
  return mixer(`prices:${seed}`).mixed([like(own, 0.6), like(own, 0.8), like(own, 1.5), like(own, 2), "Free", "Free", "Free"]);
}
/** The other videos' lengths in seconds: three as short as a clip, one of them shorter than most, and four longer ones. A clip's 0:30 is then one of several. */
function lengthsFor(seed: string): number[] {
  const { between, mixed } = mixer(`lengths:${seed}`);
  return mixed([between(12, 24), between(27, 43), between(46, 59), between(130, 290), between(320, 530), between(560, 880), between(1080, 2800)]);
}

/** Which of the other videos have no words in their sound: two or three, those that say so first. A tested clip without speech is then not the only one. */
function quietOf(others: OtherItem[], seed: string): Set<number> {
  const { between, mixed } = mixer(`quiet:${seed}`), says = (i: number) => Number(/\bno (?:talking|voice)\b/i.test(others[i]!.body));
  const all = mixed(others.map((_, i) => i)).sort((a, b) => says(b) - says(a));
  return new Set(all.slice(0, Math.max(between(2, 3), all.filter(says).length)));
}

/** A still: its second, its picture (null when it took too long to draw), the caption that shows then and what is said. */
type Still = { at: number | null; src: string | null; words: string; said: string };
/** An app or video as the pages draw it. `icon` is an app's icon or a video's picture. */
type Item = { path: string; title: string; by: string; line: string; category: string; price: string; body: string; icon: string | null; shots: (string | null)[]; long: string; stills: Still[] };

const still = (s: Still, sound: boolean) => `<figure>${s.src ? image(s.src, s.at === null ? "Frame" : `Frame at ${clock(s.at)}`) : `<div class="none">This part took too long to draw.</div>`}<figcaption>${s.at === null ? "" : `<b>${clock(s.at)}</b>`}${visible(s.words) ? `<p dir="auto">${escape(s.words)}</p>` : ""}${sound ? `<b>What is said</b><p dir="auto">${escape(s.said || "Nothing")}</p>` : ""}</figcaption></figure>`;
const stills = (all: Still[], sound = false) => `<div class="stills">${all.map((s) => still(s, sound)).join("")}</div>`;

/** Said after a video's last still, on every video alike: nobody should take the end of what was uploaded for the end of the video. */
const ALL = `<p class="note">Only the opening can be watched here.</p>`;

/** The scene for an app or a video among others. `place` is its place on the shelf, from 1. */
export function shelfScene(subject: Subject, files: SceneFile[], device: Device, place: number, others: OtherItem[] = shelfOf(subject).others): Scene {
  const apps = subject.type !== "youtube", app = readListing(subject), clip = readClip(subject), { seed } = app, out = new Map<string, SceneFile>();
  const serve = (path: string, name: string | undefined): string | null => {
    const f = name === undefined ? undefined : files.find((x) => x.name === name && x.from === undefined);
    if (!f || f.late || !shown(f)) return null;
    out.set(path, f);
    return path;
  };
  const draw = (path: string, what: { draw: string; tone: number }, shape: number, frame = 0) => { if (!out.has(path)) out.set(path, pictureOf(what, shape, frame)); return path; };
  // No two items have the same picture, and the tested app has a drawing of its own when its icon can't be shown.
  const used = new Set<string>(), art = others.map((x) => { let tone = x.tone; while (used.has(`${x.draw}${tone % TONES.length}`) && tone < x.tone + TONES.length) tone++; used.add(`${x.draw}${tone % TONES.length}`); return { draw: x.draw, tone }; });
  const free = DRAWINGS.filter((d) => !others.some((x) => x.draw === d));

  // What the tested listing lacks, the others don't show either: a part only one item misses would point at it.
  const subtitled = visible(app.subtitle), firstOf = (x: { line: string; body: string }) => (visible(x.line) ? x.line : short(linesOf(x.body)[0] ?? "", LINE));
  const has = { line: subtitled || linesOf(app.text).length > 0, category: visible(app.category), by: visible(apps ? app.maker : clip.channel), body: linesOf(app.text).length > 0 };
  const lineMost = Math.max(...others.map((x) => graphemes(firstOf(x))), 0);
  const drawn = apps ? undefined : clip.video?.name, frames = drawn === undefined ? [] : framesOf(files, drawn);
  const late = frames.length ? files.filter((f) => f.from === drawn && f.late && f.name !== "speech.json") : [], order = [...frames, ...late].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  const seconds = clip.seconds ?? (frames.at(-1)?.at ?? 0) + 3, cues = cuesOf(clip.captions, seconds), spoken = drawn === undefined ? [] : speechOf(files, drawn);
  const own: Still[] = order.map((f, i) => {
    const src = f.late ? null : `/f/v/${f.at}.jpg`, until = order[i + 1]?.at ?? Infinity;
    if (src) out.set(src, f);
    return { at: f.at ?? null, src, words: f.at === undefined ? "" : cueAt(cues, f.at, until), said: f.at === undefined ? "" : cueAt(spoken, f.at, until) };
  });
  const captioned = own.some((s) => s.words);

  const price = visible(app.price) ? short(app.price, PRICE) : "Free", prices = pricesFor(price, seed), lengths = lengthsFor(seed);
  const icon = apps ? serve("/f/icon", app.icon?.name) ?? draw("/f/b/own.svg", { draw: free[hash(seed) % free.length] ?? DRAWINGS[0]!, tone: hash(seed) % TONES.length }, 1) : serve("/f/thumb", clip.thumb?.name);
  const mine: Item = {
    path: SHELF.own, title: visible(subject.title) ? clean(subject.title).trim() : apps ? "App" : "Video", by: apps ? app.maker : clip.channel, category: app.category, price, body: app.text, icon,
    line: short(firstOf({ line: app.subtitle, body: app.text }), Math.max(lineMost, 20)), shots: apps ? app.shots.slice(0, MOST_SHOTS).map((f, i) => serve(`/f/shot/${i + 1}`, f.name)) : [],
    // What was uploaded is the opening, so its length says nothing. Without the whole video's, none of them shows one.
    long: clip.whole ? clock(clip.whole) : "", stills: own,
  };
  // The others' pictures have the shape of the tested listing's.
  const first = out.get("/f/shot/1"), size = first && pictureSize(first.bytes, first.mime), shape = size ? Math.min(2, Math.max(0.45, size.width / size.height)) : 0.5;
  const quiet = quietOf(others, seed), rest = others.map((x, i): Item => {
    const at = `/f/b/${i + 1}`, says = x.body.split(/(?<=[.!?])\s+|\n/).filter(visible), nth = (k: number) => says[Math.min(k, says.length - 1)] ?? "";
    return {
      path: `${SHELF.other}${i + 1}`, title: x.title, by: has.by ? x.by : "", line: has.line ? firstOf(x) : "", category: has.category ? x.category : "", price: prices[i % prices.length]!, body: has.body ? x.body : "",
      icon: draw(`${at}.svg`, art[i]!, apps ? 1 : 16 / 9), shots: mine.shots.map((_, k) => draw(`${at}-s${k}.svg`, { ...art[i]!, tone: art[i]!.tone + k + 1 }, shape, k)), long: mine.long && clock(lengths[i % lengths.length]!),
      stills: own.map((s, k) => { const frame = Math.min(s.at ?? 6, 6); return { at: s.at, src: draw(`${at}-v${frame}.svg`, art[i]!, 16 / 9, frame), words: captioned ? nth(k) : "", said: quiet.has(i) ? "" : nth(k) }; }),
    };
  });
  const spot = Math.min(Math.max(1, Math.floor(place) || 1), rest.length + 1) - 1, all = [...rest.slice(0, spot), mine, ...rest.slice(spot)];

  const nav = apps ? "App store" : "Video app", kind = apps ? "app" : "video", home = apps ? "Back to results" : "Back to videos";
  const alone = (path: string, title: string, to: string, back: string, inside: string) => out.set(path, pageFile(doc(title, CSS, `<nav aria-label="${nav}" class="bar"><a href="${to}">${back}</a></nav><main><div class="own-item">${inside}</div></main>`)));
  const stop = (path: string, title: string, says: string) => out.set(path, pageFile(doc(title, CSS, `<main class="done"><p>${says}</p><nav aria-label="${nav}"><a class="btn" href="${SHELF.list}">${home}</a></nav></main>`)));
  /** A page under an item's own has the same address as the tested one's, under its own. */
  const under = (x: Item, page: string) => x.path + page.slice(SHELF.own.length);
  const wide = (x: Item) => `<div class="wide">${image(x.icon, "Video picture")}${x.long && `<span class="long">${x.long}</span>`}</div>`;

  const appPage = (x: Item, whole: boolean) => {
    const shots = x.shots.map((src, i) => (src ? `<a href="${under(x, SHELF.shot)}${i + 1}">${image(src, `Screenshot ${i + 1} of ${x.shots.length}`)}</a>` : image(null, ""))).join("");
    return `<div class="top">${image(x.icon, "App icon", "icon")}<div><h1 dir="auto">${escape(x.title)}</h1>${subtitled ? p("sub", x.path === SHELF.own ? app.subtitle : x.line) : ""}${p("by", x.by)}${p("cat", x.category)}</div></div><div class="go"><a class="btn" href="${under(x, SHELF.get)}">Get</a>${p("price", x.price)}</div>${shots && `<h2>Screenshots</h2><div class="shots">${shots}</div>`}${linesOf(x.body).length ? `<h2>About this app</h2>${wordsOf(x.body, whole ? null : under(x, SHELF.more))}` : ""}`;
  };
  const videoPage = (x: Item, whole: boolean) => {
    const start = x.stills.filter((s) => s.at !== null && s.at <= 3);
    const opening = x.stills.length ? `<h2>The first seconds, sound off</h2>${stills(start)}<div class="go"><a class="btn" href="${under(x, SHELF.watch)}">Keep watching</a><a href="${under(x, SHELF.save)}">Save for later</a></div>` : `<p>This video has no opening to show.</p><div class="go"><a href="${under(x, SHELF.save)}">Save for later</a></div>`;
    return `${wide(x)}<h1 dir="auto">${escape(x.title)}</h1>${p("by", x.by)}${opening}${linesOf(x.body).length ? `<h2>About this video</h2>${wordsOf(x.body, whole ? null : under(x, SHELF.more), 2)}` : ""}`;
  };
  const inside = apps ? appPage : videoPage;
  for (const x of all) {
    const back = `Back to the ${kind}`;
    alone(x.path, x.title, SHELF.list, home, inside(x, false));
    if (isCut(x.body, apps ? Infinity : 2)) alone(under(x, SHELF.more), x.title, x.path, back, inside(x, true));
    if (apps) {
      stop(under(x, SHELF.get), "Get", "The study stops here. Count the app as downloaded.");
      x.shots.forEach((src, i) => {
        const n = i + 1, of = `Screenshot ${n} of ${x.shots.length}`, to = (k: number, says: string) => (k < 1 || k > x.shots.length ? "" : `<a href="${under(x, SHELF.shot)}${k}">${says}</a>`), turn = to(n - 1, "Previous") + to(n + 1, "Next");
        alone(`${under(x, SHELF.shot)}${n}`, `${of}, ${x.title}`, x.path, back, `<h1>${of}</h1>${image(src, of, "big")}${turn && `<p class="turn">${turn}</p>`}`);
      });
      continue;
    }
    stop(under(x, SHELF.save), "Saved", "Saved.");
    if (!x.stills.length) continue;
    const top = `<h1 dir="auto">${escape(x.title)}</h1>${p("by", x.by)}`, heard = x.stills.some((s) => visible(s.said));
    alone(under(x, SHELF.watch), x.title, x.path, back, `${top}<div class="go"><a class="btn" href="${under(x, SHELF.sound)}">Turn sound on</a></div><h2>The video, sound off</h2>${stills(x.stills)}${ALL}`);
    alone(under(x, SHELF.sound), x.title, x.path, back, `${top}<h2>The video, sound on</h2>${heard ? "" : "<p>You can’t make out any words.</p>"}${stills(x.stills, heard)}${ALL}`);
  }

  const name = (x: Item) => `<h2 dir="auto"><a class="name" href="${x.path}">${escape(short(x.title, TITLE))}</a></h2>`;
  const row = (x: Item) => `<li><div class="row">${image(x.icon, "App icon", "icon")}<div>${name(x)}${p("line", x.line)}${p("cat", short(x.category, NAME))}</div>${p("price", x.price)}</div></li>`;
  const card = (x: Item) => `<li><div class="card">${wide(x)}${name(x)}${p("by", short(x.by, NAME))}</div></li>`;
  const head = apps ? (visible(app.term) ? `Apps for “${clean(app.term)}”` : "Apps") : "Videos for you";
  const list = apps ? `<p class="count">${all.length} apps</p><ul class="apps">${all.map(row).join("")}</ul>` : `<ul class="videos">${all.map(card).join("")}</ul>`;
  return { html: doc(head, apps || device === "phone" ? CSS : CSS + GRID, `<nav aria-label="${nav}" class="bar"><a href="${SHELF.list}" aria-current="page">${apps ? "Apps" : "Videos"}</a></nav><main><h1 dir="auto">${escape(head)}</h1>${list}</main>`), files: out, read: SHELF.own, message: ".own-item" };
}
