// A social ad or a post under test, met in a made-up feed among made-up posts. The pages' paths say what each viewer did (FEED in the
// engine), so nothing is asked of them. The feed looks like no real network: no script, no logo, no icons, plain words, grey and one blue.
import { adPosition, cutText, FEED, graphemes, hostOf, POST_LIMITS, readPost, webAddress, wholeIn, type Device, type FeedStyle, type Post, type Subject } from "@climbos/engine";
import { pictureOf, TONES } from "./feed-art.ts";
import { hash, mulberry32 } from "./fillers.ts";
import { escape } from "./html.ts";
import { cueAt, cuesOf, framesOf, speechOf } from "./media.ts";
import { pictureSize, shown } from "./picture.ts";
import { isOwn } from "./results-bank.ts";
import type { Scene, SceneFile } from "./index.ts";
import BANK from "./feed-bank.json" with { type: "json" };

const BLUE = "#1a5fd0";
/** How tall a feed draws a picture at least and at most, of its width: flatter or taller ones are cropped, as feeds do. The check of a picture's shape goes by the same numbers. */
const cropped = (style: FeedStyle) => { const { narrowest, widest } = wholeIn(style); return `.media img{min-height:${(100 / widest).toFixed(2)}cqw;max-height:${(100 / narrowest).toFixed(2)}cqw}\n`; };

// Every post and every line in it clips what is inside, so no text (stacked accents, a turned reading direction) can reach
// another post or the links under its own. The tested post has a class of its own for the audit to find; no rule may use it.
const CSS = `*{box-sizing:border-box}
html{color-scheme:light}
body{margin:0;background:#eff0f2;color:#1d1f23;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%}
a{color:${BLUE};text-decoration:none}
a:hover{text-decoration:underline}
.wrap{width:100%;max-width:560px;margin:0 auto}
.top{background:#fff;border-bottom:1px solid #dfe1e5;padding:12px 16px;font-size:17px;font-weight:600}
main{padding:16px 0 40px}
.post{margin:0 0 14px;background:#fff;border:1px solid #dfe1e5;border-radius:10px;overflow:hidden;contain:paint}
.head{display:flex;align-items:center;gap:10px;padding:12px 16px 0}
.mark{flex:none;width:36px;height:36px;border-radius:50%;background:#e4e7ec;color:#3a3d42;font-size:13px;font-weight:600;line-height:36px;text-align:center;overflow:hidden}
.who{flex:1;min-width:0}
.who a,.handle{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.who a{color:inherit;font-weight:600}
.handle,.when{font-size:13px;color:#5b6068}
.when{flex:none}
.text{margin:8px 16px 0;overflow:hidden;overflow-wrap:anywhere;white-space:pre-line}
.more{display:inline-block;margin:0 16px;padding:2px 0}
.media{margin-top:12px;background:#e4e7ec;container-type:inline-size;position:relative;overflow:hidden}
.media:first-child{margin-top:0}
.media img{display:block;width:100%;height:auto;object-fit:cover}
.media>a{display:block;position:relative;color:inherit}
.none{display:flex;align-items:center;justify-content:center;min-height:200px;padding:16px;background:#e4e7ec;color:#4a4e55;text-align:center}
.play>i{position:absolute;top:50%;left:50%;width:56px;height:56px;margin:-28px 0 0 -28px;border-radius:50%;background:rgba(20,22,26,.62)}
.play>i::after{content:"";position:absolute;top:17px;left:21px;border:solid transparent;border-width:11px 0 11px 18px;border-left-color:#fff}
.long{position:absolute;right:10px;bottom:10px;padding:0 6px;border-radius:4px;background:rgba(20,22,26,.72);color:#fff;font-size:12px;line-height:20px;font-variant-numeric:tabular-nums}
.cap{margin:0;padding:8px 16px;background:#24272c;color:#fff;font-size:14px;overflow:hidden;overflow-wrap:anywhere}
.pager{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:8px 16px 0;font-variant-numeric:tabular-nums}
.pager a{padding:4px 0;font-weight:600}
.words{display:flex;align-items:center;justify-content:center;min-height:62cqw;padding:28px}
.words p{margin:0;font-size:28px;line-height:1.25;font-weight:600;text-align:center;overflow-wrap:anywhere}
${TONES.map((t, i) => `.t${i}{background:${t[0]};color:${t[3]}}`).join("\n")}
.row{padding:10px 16px 0}
.row h3{margin:0 0 6px;font-size:13px;font-weight:600;color:#5b6068}
.stills{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
figure{margin:0;min-width:0;font-size:13px;line-height:1.4}
figure img{display:block;width:100%;height:auto;max-height:240px;object-fit:contain;background:#e4e7ec}
figure .none{min-height:80px;padding:8px}
figcaption p{margin:0}
.cap,.stills p{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
figcaption{overflow:hidden;overflow-wrap:anywhere;padding-top:4px}
figcaption b{display:block;color:#5b6068;font-weight:400;font-variant-numeric:tabular-nums}
.row .links{display:flex;flex-wrap:wrap;gap:0 20px;padding-top:4px}
.row .links a{padding:6px 0;font-weight:600}
.frames{padding:12px 16px 0;display:grid;gap:18px}
.frames figure{display:flex;flex-wrap:wrap;gap:8px 16px;font-size:15px}
.frames img,.frames .none{flex:1 1 260px;min-width:0;max-width:100%;max-height:560px}
.frames figcaption{flex:1 1 180px;padding:0}
.frames p{margin:0 0 6px;overflow:hidden}
.go{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin:12px 16px 0;padding:10px 12px;border:1px solid #dfe1e5;border-radius:8px;background:#f6f7f8;color:inherit}
.go>span{flex:1 1 110px;min-width:0;overflow:hidden;overflow-wrap:anywhere}
.go b,.go small{display:block;overflow:hidden}
.go b{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.go small{font-size:13px;color:#5b6068}
.go em{flex:0 1 auto;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:7px 14px;border-radius:8px;background:${BLUE};color:#fff;font-style:normal;font-weight:600}
.acts{display:flex;gap:4px;padding:8px 10px}
.acts a{flex:1;padding:8px 0;border-radius:8px;color:#4a4e55;font-weight:600;font-size:14px;text-align:center}
.back{display:block;margin:0 0 14px;font-weight:600}
.done{padding:48px 20px;text-align:center}
.done p{margin:0 0 16px;font-size:17px;overflow:hidden;overflow-wrap:anywhere}
.btn{display:inline-block;padding:8px 16px;border:0;border-radius:8px;background:${BLUE};color:#fff;font:inherit;font-weight:600;cursor:pointer}
.write{padding:16px}
.write label{display:block;margin-bottom:8px;font-weight:600}
.write textarea{display:block;width:100%;height:110px;margin-bottom:12px;padding:10px 12px;border:1px solid #cfd3d9;border-radius:8px;background:#fff;color:inherit;font:inherit;resize:none}
`;
/** All that a page of one line needs: there are many, and each viewer has their own. */
const PLAIN = CSS.split("\n").filter((l) => /^(?:\*|html|body|a[{:]|\.wrap|\.top|\.done|\.btn)/.test(l)).join("\n");
const PHONE = `main{padding:8px 0 32px}
.post{border-width:1px 0;border-radius:0;margin-bottom:8px}
.back{margin:4px 16px 12px}
`;
// What sets one feed apart from another: where the picture stands and how large the words are.
const STYLES: Record<FeedStyle, string> = {
  photo: ".words p{font-size:32px}.words{min-height:88cqw}",
  work: ".who a{font-size:16px}",
  short: ".text{font-size:17px}.mark{width:28px;height:28px;line-height:28px;font-size:11px}.media{margin:12px 16px 0;border-radius:10px}",
  // One post to a screen. The words cover the bottom of the picture and the links its right edge, where such apps cover it.
  video: `main{padding:0 0 32px}
.wrap{max-width:460px}
.stage{position:relative;height:100vh;min-height:720px;overflow:hidden;background:#4a4e55}
.stage>.media{position:absolute;inset:0;margin:0;background:#24272c}
.stage .media>a,.stage .media img,.stage .words,.stage .none{width:100%;height:100%;min-height:0;max-height:none}
.stage .media img{object-fit:contain}
.stage .play>i{top:42%}
.stage .long{top:12px;right:12px;bottom:auto}
.over{position:absolute;left:0;right:100px;bottom:0;max-height:48%;overflow:hidden;display:flex;flex-direction:column;padding:40px 0 14px;background:linear-gradient(rgba(20,22,26,0),rgba(20,22,26,.78) 40px);color:#fff}
.over>*{flex:none}
.over .text{flex:0 1 auto;min-height:0}
.over a,.over .handle,.over .when{color:#fff}
.over .more{align-self:flex-start;text-decoration:underline}
.over .cap{margin:0 16px;padding:6px 10px;border-radius:4px;max-height:58px}
.over .go{background:#fff;color:#1d1f23;border:0}
.over .go small{white-space:nowrap;text-overflow:ellipsis}
.stage .acts{position:absolute;right:0;bottom:0;width:100px;flex-direction:column;gap:8px;padding:0 8px 14px 4px}
.stage .acts a{flex:none;padding:12px 0;background:rgba(255,255,255,.92);color:#1d1f23;font-size:13px}
.row{padding-bottom:12px}
/* A phone zoomed for poor sight is 260 wide: a taller screen keeps the name, the words and the button readable. */
@media(max-width:320px){.stage{min-height:920px}.over .head{flex-wrap:wrap}.over .when{flex-basis:100%}}
`,
};

/** A made-up post. `ad` makes it another business's sponsored post, and `card` is a few words on a flat colour in place of its picture. */
export type Filler = { name: string; handle: string; text: string; draw: string; /** Its photograph, by name. */ photo: string; tone: number; card?: { words: string; tone: number }; ad?: { headline: string; button: string; host: string } };
/** How many of the other posts are sponsored: a lone “Sponsored” would point at the post under test. */
const OTHER_ADS = 2;
/** `n` made-up posts for a feed, picked the same way every time for the same seed: ordinary ones, then the sponsored ones. Never one from the tested account. */
export function feedBank(style: FeedStyle, seed: string, own: { name: string; host: string }, n = 8): Filler[] {
  const rand = mulberry32(hash(`feed:${style}:${seed}`));
  const pool = (BANK[style] as Filler[]).filter((f) => !isOwn({ host: own.host, business: own.name }, f.ad?.host ?? "", f.name));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  // Two of the same drawing in one feed would look made up, so those come last.
  const drawn = new Set<string>();
  const pick = (from: Filler[], most: number) => {
    const fresh = from.filter((f) => !drawn.has(f.draw) && drawn.add(f.draw)), all = [...fresh, ...from.filter((f) => !fresh.includes(f))].slice(0, most);
    drawn.clear();
    for (const f of all) drawn.add(f.draw);
    return all;
  };
  const ordinary = pick(pool.filter((f) => !f.ad), n - OTHER_ADS);
  return [...ordinary, ...pick(pool.filter((f) => f.ad), OTHER_ADS)];
}

type Place = 2 | 3 | 4;
/** The tested post's place in the feed, from the top, for the viewer at `i`. Every three viewers get all three places. Never the first. */
export const feedPosition = (seed: string, i = 0) => (adPosition(seed, i) + 1) as Place;
/** Where the other sponsored posts then stand, never next to it. In one of the three, one comes before it. */
const ADS_AT: Record<Place, number[]> = { 2: [5, 8], 3: [6, 9], 4: [2, 7] };
/** When a post went up, by its place. */
const TIMES = ["12 min", "35 min", "1 h", "2 h", "2 h", "4 h", "5 h", "7 h", "9 h"];

/** A still: its second, its picture (null when it took too long to draw) and the caption that shows then. */
type Still = { at: number | null; src: string | null; words: string };
type Media =
  | { kind: "none" }
  | { kind: "card"; words: string; tone: number; plays: boolean }
  | { kind: "pictures"; srcs: (string | null)[]; at: number }
  | { kind: "video"; stills: Still[]; length: string };
/** Where each of a post's links leads. */
type Links = Record<"go" | "more" | "watch" | "sound" | "like" | "comment" | "sent" | "share" | "hide" | "profile", string> & { slide: (n: number) => string };
/** `said` is what is spoken during each still, empty when no words can be made out. `opens` is what tapping through leads to. */
type Item = { /** Whether an address in its words can be tapped: in a photo or a video feed only an ad's can. */ taps: boolean; said: string[]; opens: string; own: boolean; name: string; handle: string; when: string; text: string; media: Media; strip: { headline: string; host: string; button: string } | null; to: Links };

const OWN: Links = { ...FEED, slide: (n) => `${FEED.slide}${n}` };
/** A made-up post answers every tap as the tested one does, under a path of its own. */
const linksTo = (path: string): Links => ({ more: path, go: `${path}/go`, watch: `${path}/watch`, sound: `${path}/sound`, like: `${path}/like`, comment: `${path}/comment`, sent: `${path}/comment/sent`, share: `${path}/share`, hide: `${path}/hide`, profile: `${path}/profile`, slide: (n) => `${path}/slide/${n}` });

export const clock = (seconds: number) => { const s = Math.round(seconds), h = Math.floor(s / 3600), two = (n: number) => String(n).padStart(2, "0"); return `${h ? `${h}:${two(Math.floor(s / 60) % 60)}` : Math.floor(s / 60)}:${two(s % 60)}`; };
/** Without characters nobody sees and halves of broken ones. Line breaks stay. */
export const clean = (text: string) => text.replace(/\r\n?/g, "\n").replace(/(?![\n\t])\p{Cc}|\p{Cs}/gu, "");
/** The most lines of a post that show before “more”, so one made of empty lines doesn't push the feed away. */
const MOST_LINES = 8;
/** What shows of a text in the feed, and whether that is less than all of it. */
function cutFor(text: string, style: FeedStyle): { text: string; cut: boolean } {
  const { cut } = POST_LIMITS[style], some = (graphemes(text) > cut ? cutText(text, cut) : text).split("\n").slice(0, MOST_LINES).join("\n");
  return { text: some.trimEnd(), cut: some.length < text.length };
}
/** A web address as people write one. Without https or www it has to end the way websites do, so a missing space after a full stop isn't one. */
const ADDRESS = /(?:https?:\/\/|www\.)[^\s<>"]+|(?<![\p{L}\p{N}@._-])(?:[a-z0-9-]+\.)+(?:com|net|org|co|io|app|shop|store|info|biz|example|uk|de|fr|es|it|nl|eu|ca|au|in)(?![\p{L}\p{N}_-])(?:\/[^\s<>"]*)?/giu;
/** Addresses found in a text, without the full stop or bracket after them. */
const addresses = (text: string) => [...text.matchAll(ADDRESS)].map((m) => ({ at: m.index, words: m[0].replace(/(?<![.,;:!?)\]'’”])[.,;:!?)\]'’”]+$/u, "") }));
/** The website of the first address in a text. */
const addressIn = (text: string) => { const url = webAddress(addresses(text)[0]?.words ?? ""); return url ? hostOf(url) : undefined; };
/** The text as typed, its web addresses links to `go`. */
function linked(text: string, go: string): string {
  let out = "", from = 0;
  for (const { at, words } of addresses(text)) {
    out += `${escape(text.slice(from, at))}<a href="${go}" dir="auto">${escape(words)}</a>`;
    from = at + words.length;
  }
  return out + escape(text.slice(from));
}

const initials = (name: string) => (name.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? []).slice(0, 2).map((w) => cutText(w, 1).toUpperCase()).join("");
const image = (src: string | null, name: string) => (src ? `<img decoding="sync" src="${src}" alt="${escape(`Picture from ${name}`)}">` : `<div class="none">Picture not shown</div>`);
const LATE = `<div class="none">This part took too long to draw.</div>`;
const head = (p: Item) => `<div class="head"><span class="mark" aria-hidden="true">${escape(initials(p.name))}</span><div class="who"><a href="${p.to.profile}" dir="auto">${escape(p.name)}</a>${p.handle ? `<span class="handle" dir="auto">@${escape(p.handle)}</span>` : ""}</div><span class="when">${p.when}</span></div>`;
const words = (p: Item, style: FeedStyle | null) => {
  if (!p.text) return "";
  const some = style ? cutFor(p.text, style) : { text: p.text, cut: false };
  return `<p class="text" dir="auto">${p.taps ? linked(some.text, p.to.go) : escape(some.text)}${some.cut ? "…" : ""}</p>${some.cut ? `<a class="more" href="${p.to.more}">more</a>` : ""}`;
};
const strip = (p: Item) => (p.strip ? `<a class="go" href="${p.to.go}"><span>${p.strip.headline ? `<b dir="auto">${escape(p.strip.headline)}</b>` : ""}<small dir="auto">${escape(p.strip.host)}</small></span>${p.strip.button ? `<em dir="auto">${escape(p.strip.button)}</em>` : ""}</a>` : "");
const acts = (p: Item) => `<nav class="acts" aria-label="This post">${(["like", "comment", "share", "hide"] as const).map((a) => `<a href="${p.to[a]}">${a[0]!.toUpperCase()}${a.slice(1)}</a>`).join("")}</nav>`;
const post = (p: Item, inside: string) => `<article class="post${p.own ? " own" : ""}">${inside}</article>`;

const cover = (m: Extract<Media, { kind: "video" }>) => m.stills.find((s) => s.src);
/** The picture, card or first frame. An ad's picture leads where its button does, as in any feed. */
function media(p: Item): string {
  const m = p.media;
  if (m.kind === "none") return "";
  const box = (inside: string) => `<div class="media">${inside}</div>`;
  if (m.kind === "pictures") { const at = image(m.srcs[m.at - 1] ?? null, p.name); return box(p.strip ? `<a href="${p.to.go}">${at}</a>` : at); }
  if (m.kind === "card") { const card = `<div class="words t${m.tone}"><p>${escape(m.words)}</p></div>`; return box(m.plays ? `<a class="play" href="${p.to.watch}">${card}<i></i></a>` : card); }
  const first = cover(m);
  return box(first ? `<a class="play" href="${p.to.watch}">${image(first.src, p.name)}<i></i>${m.length ? `<span class="long">${m.length}</span>` : ""}</a>` : `<div class="none">This video couldn’t be played.</div>`);
}
/** What shows with the picture: the caption on the first frame, or which of several pictures this is. */
function under(p: Item): string {
  const m = p.media;
  if (m.kind === "video") { const first = cover(m); return first?.words ? `<p class="cap" dir="auto">${escape(first.words)}</p>` : ""; }
  if (m.kind !== "pictures" || m.srcs.length < 2) return "";
  const back = m.at > 1 ? `<a href="${m.at === 2 ? FEED.list : p.to.slide(m.at - 1)}">Back</a>` : "", next = m.at < m.srcs.length ? `<a href="${p.to.slide(m.at + 1)}">Next</a>` : "";
  return `<div class="pager">${back}<span>${m.at} / ${m.srcs.length}</span>${next}</div>`;
}
const still = (s: Still, name: string, said = "") => `<figure>${s.src ? image(s.src, name) : LATE}<figcaption>${s.at === null ? "" : `<b>${clock(s.at)}</b>`}${s.words ? `<p dir="auto">${escape(s.words)}</p>` : ""}${said}</figcaption></figure>`;
/** The first seconds as someone scrolling past sees them. */
function plays(p: Item): string {
  if (p.media.kind !== "video" || !cover(p.media)) return "";
  const first = p.media.stills.filter((s) => s.at !== null && s.at >= 1 && s.at <= 3);
  return `<div class="row">${first.length ? `<h3>As it plays, sound off</h3><div class="stills">${first.map((s) => still(s, p.name)).join("")}</div>` : ""}<div class="links"><a href="${p.to.watch}">Keep watching</a><a href="${p.to.sound}">Turn sound on</a></div></div>`;
}
/** A post in the feed. The tested post and the others are drawn by this same code, so nothing but what is in them tells them apart. */
function inFeed(p: Item, style: FeedStyle): string {
  if (style === "video") return post(p, `<div class="stage">${media(p)}<div class="over">${under(p)}${head(p)}${words(p, style)}${strip(p)}</div>${acts(p)}</div>${plays(p)}`);
  const shows = media(p) + under(p) + plays(p);
  return post(p, `${style === "photo" ? shows + head(p) + words(p, style) : head(p) + words(p, style) + shows}${strip(p)}${acts(p)}`);
}

/** The tested post's media, its files put where the scene serves them. A file that isn't the picture it says it is never gets there. */
function ownMedia(own: Post, files: SceneFile[], out: Map<string, SceneFile>): Media {
  const video = own.video?.name, drawn = video === undefined ? [] : framesOf(files, video);
  if (video !== undefined && (drawn.length || !own.pictures.length)) {
    const late = drawn.length ? files.filter((f) => f.from === video && f.late) : [];
    const order = [...drawn, ...late].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
    const cues = cuesOf(own.captions, secondsOf(own, drawn));
    return {
      kind: "video", length: own.seconds ? clock(own.seconds) : "",
      stills: order.map((f, i) => {
        const src = f.late ? null : `/f/v/${f.at}.jpg`;
        if (src) out.set(src, f);
        return { at: f.at ?? null, src, words: f.at === undefined ? "" : cueAt(cues, f.at, order[i + 1]?.at ?? Infinity) };
      }),
    };
  }
  if (!own.pictures.length) return { kind: "none" };
  return {
    kind: "pictures", at: 1,
    srcs: own.pictures.map((p, i) => {
      const f = files.find((x) => x.name === p.name && x.from === undefined);
      if (!f || f.late || !shown(f)) return null;
      out.set(`/f/i/${i + 1}`, f);
      return `/f/i/${i + 1}`;
    }),
  };
}
/** The video's length, or a little past its last frame when that isn't known. */
const secondsOf = (own: Post, drawn: SceneFile[]) => own.seconds ?? (drawn.at(-1)?.at ?? 0) + 3;

/** The feed, then the page each act ends on. `viewer` is which of the test's people is looking, counted from 0: it only moves the posts about, the tested one included. */
export function feedScene(subject: Subject, files: SceneFile[], device: Device, viewer = 0): Scene {
  const own = readPost(subject), { style } = own, text = clean(own.text), url = webAddress(own.finalUrl), host = url ? hostOf(url) : addressIn(text) ?? "";
  const out = new Map<string, SceneFile>(), css = CSS + (device === "phone" ? PHONE : "") + (style === "video" ? "" : cropped(style)) + STYLES[style];
  const doc = (body: string, style = css) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Feed</title><style>${style}</style></head><body><header class="top"><div class="wrap">Feed</div></header>${body}</body></html>`;
  const page = (path: string, body: string, style?: string) => out.set(path, { name: "page.html", mime: "text/html", bytes: new TextEncoder().encode(doc(body, style)) });
  const back = (words = "Back to the feed", cls = "back") => `<a class="${cls}" href="${FEED.list}">${words}</a>`;
  const alone = (path: string, body: string) => page(path, `<main class="wrap">${back()}${body}</main>`);
  const stop = (path: string, words: string) => page(path, `<main class="wrap done"><p>${escape(words)}</p>${back("Back to the feed", "btn")}</main>`, PLAIN);

  const position = feedPosition(own.seed, viewer), name = clean(own.name) || host || "Account", handle = clean(own.handle).replace(/^@+/, "");
  const film = ownMedia(own, files, out), clipName = own.video?.name, typed = clipName === undefined ? [] : cuesOf(own.speech, secondsOf(own, framesOf(files, clipName)));
  const cues = typed.length || clipName === undefined ? typed : speechOf(files, clipName);
  const said = film.kind === "video" ? film.stills.map((s, i) => (s.at === null ? "" : cueAt(cues, s.at, film.stills[i + 1]?.at ?? Infinity))) : [];
  const taps = style === "work" || style === "short";
  const mine: Item = {
    taps: taps || own.sponsored, own: true, name, handle, text, said, opens: host || (own.sponsored ? "the advertiser’s website" : "a page outside the feed"), when: own.sponsored ? "Sponsored" : TIMES[position - 1]!, media: film, to: OWN,
    // An ad always has a way through, also with no headline, button or address.
    strip: own.sponsored ? { headline: clean(own.headline), host: host || name, button: clean(own.button) } : null,
  };

  const others = feedBank(style, own.seed, { name: own.name, host: subject.fields.brand?.trim() || host });
  const captioned = mine.media.kind === "video" && mine.media.stills.some((s) => s.words), known = mine.media.kind !== "video" || mine.media.length !== "";
  const times = mine.media.kind === "video" ? mine.media.stills.flatMap((s) => s.at ?? []) : [];
  // Pictures beside the tested post's picture have its shape. Upright phone photos may say they lie down, which here only turns one of these.
  const first = [...out.values()][0], size = first && pictureSize(first.bytes, first.mime), usual = { photo: 1, work: 1.91, short: 1.91, video: 9 / 16 }[style];
  const { narrowest, widest } = style === "video" ? /* Shown whole at any shape, so theirs may be any too. */ { narrowest: 0.5, widest: 2 } : wholeIn(style);
  const like = size ? Math.min(widest, Math.max(narrowest, size.width / size.height)) : usual;
  const drawing = (i: number, k: number, more: { nth?: number; frame?: number }) => {
    const f = others[i]!, path = `/f/b/${i + 1}-${k}.svg`;
    out.set(path, pictureOf(f, alike(f, i) ? like : usual, more.frame, more.nth));
    return path;
  };
  /** The other ads and two ordinary posts show the same kind of media as the tested post. The rest vary, as a feed does. */
  const alike = (f: Filler, i: number) => !!f.ad || i < 2;
  /** What a made-up video says, and shows as captions: its own words, a sentence at a time. */
  const sentences = (f: Filler, n: number) => { const all = f.text.split(/(?<=[.!?])\s+/); return Array.from({ length: n }, (_, k) => all[Math.min(k, all.length - 1)]!); };
  const clip = (i: number, at: number[], captions: boolean): Media => {
    const said = sentences(others[i]!, at.length);
    return { kind: "video", length: known ? clock(8 + (hash(others[i]!.name) % 38)) : "", stills: at.map((t, k) => ({ at: t, src: drawing(i, k, { frame: t }), words: captions ? said[k]! : "" })) };
  };
  const pictures = (i: number, n: number): Media => ({ kind: "pictures", at: 1, srcs: Array.from({ length: n }, (_, k) => drawing(i, k, { nth: k })) });
  const mediaOf = (f: Filler, i: number): Media => {
    const seconds = [0, 1, 2, 3], video = mine.media.kind === "video", n = own.pictures.length;
    if (alike(f, i) || (style === "video" && video)) return video ? clip(i, times.length ? times : seconds, captioned) : n || f.ad ? pictures(i, n || 1) : { kind: "none" };
    if (f.card) return { kind: "card", ...f.card, plays: style === "video" };
    if (style === "video") return clip(i, seconds, false);
    return style === "photo" || i % 2 ? pictures(i, 1) : { kind: "none" };
  };
  const rest = others.map((f, i): Item => {
    const shows = mediaOf(f, i);
    return {
    taps: taps || !!f.ad, own: false, name: f.name, handle: handle ? f.handle : "", text: f.text, when: "", media: shows, said: shows.kind === "video" ? sentences(f, shows.stills.length) : [], opens: f.ad?.host ?? addressIn(f.text) ?? "a page outside the feed", to: linksTo(`${FEED.other}${i + 1}`),
    strip: f.ad ? { headline: own.sponsored && !own.headline ? "" : f.ad.headline, host: f.ad.host, button: own.sponsored && !own.button ? "" : f.ad.button } : null,
    };
  });
  // Each viewer starts further on, so no post keeps its place beside the tested one. A visit started again has the same turn, and so the same feed.
  const from = <T>(all: T[], by: number) => [...all.slice(by % all.length), ...all.slice(0, by % all.length)];
  const ordinary = from(rest.filter((p) => !p.strip), viewer + Math.floor(viewer / 6)), ads = from(rest.filter((p) => p.strip), Math.floor(viewer / 3));
  const all = Array.from({ length: rest.length + 1 }, (_, i) => {
    const at = i + 1, p = at === position ? mine : ADS_AT[position].includes(at) ? ads.shift()! : ordinary.shift()!;
    if (!p.own) p.when = p.strip ? "Sponsored" : TIMES[i]!;
    return p;
  });

  // The pages a post's links lead to, the same for the tested post and the others. Those that show more of a post keep everything else that can be done to it.
  const whole = (p: Item, inside: string, all = false) => post(p, `${head(p)}${words(p, all ? null : style)}${inside}${strip(p)}${acts(p)}`);
  for (const p of [mine, ...rest]) {
    const m = p.media, { to } = p;
    // The page of a made-up post is always there. The tested post's only when some of its text is cut.
    if (!p.own || cutFor(p.text, style).cut) alone(to.more, whole(p, media(p) + under(p) + plays(p), true));
    if (m.kind === "pictures") for (let at = 2; at <= m.srcs.length; at++) { const turned = { ...p, media: { ...m, at } }; alone(to.slide(at), whole(turned, media(turned) + under(turned))); }
    if (m.kind === "video" || (m.kind === "card" && m.plays)) {
      const stills = m.kind === "video" && cover(m) ? m.stills : null, heard = p.said.some(Boolean);
      const frames = (sound: boolean) => (stills ? `<div class="frames">${stills.map((s, i) => still(s, p.name, sound ? `<b>What is said</b><p dir="auto">${escape(p.said[i] || "Nothing")}</p>` : "")).join("")}</div>` : media(p));
      alone(to.watch, whole(p, `<div class="row"><div class="links"><a href="${to.sound}">Turn sound on</a></div></div>${frames(false)}`));
      alone(to.sound, whole(p, heard ? frames(true) : `<p class="text">You can’t make out any words.</p>${frames(false)}`));
    }
    stop(to.like, "You liked this.");
    stop(to.share, "You shared this.");
    stop(to.hide, "You won’t see this again.");
    stop(to.sent, "Your comment was posted.");
    stop(to.profile, `This opens ${p.name}’s profile. In this study it goes no further.`);
    stop(to.go, `This opens ${p.opens}. In this study it goes no further.`);
    alone(to.comment, `<form class="post write" action="${to.sent}" method="get"><label for="comment">Your comment</label><textarea id="comment" name="comment" maxlength="280" dir="auto"></textarea><button class="btn" type="submit">Post</button></form>`);
  }
  return { html: doc(`<main class="wrap">${all.map((p) => inFeed(p, style)).join("")}</main>`), files: out, read: FEED.list, message: ".own" };
}
