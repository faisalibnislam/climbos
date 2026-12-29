// What a social ad, a post, a set of banners, a profile and a prototype are made of: what a stored subject holds, the limits of each feed, and the paths its scene uses.
// It imports types only, so the kinds, their checks and the scenes can all read it.
import type { Device, Subject, SubjectFile } from "./types.ts";

/** The feeds a post can be met in. They look like no real network. */
export const FEED_STYLES = ["photo", "work", "short", "video"] as const;
export type FeedStyle = (typeof FEED_STYLES)[number];
/** What people are told a feed is. */
export const PLACE: Record<FeedStyle, string> = { photo: "a photo and video app", work: "a professional network", short: "a short-post app", video: "a short-video app" };

/**
 * The scenes' paths. A scene draws them and the engine counts them.
 * Tapping through is /ad/own, as for a search ad. Everything else done to the post is under /own/, so it never counts as a click.
 * A made-up post answers the same taps under its own /post/N/, and a made-up article's ordinary links are /more/N.
 * A screen that couldn't be shown keeps its place, and its page is called `missingScreen`, which is how a report knows.
 */
export const FEED = { list: "/", go: "/ad/own", more: "/own/more", watch: "/own/watch", sound: "/own/watch/sound", slide: "/own/slide/", like: "/own/like", comment: "/own/comment", sent: "/own/comment/sent", share: "/own/share", hide: "/own/hide", profile: "/own/profile", other: "/post/" } as const;
/** The tested post among the others, wherever it stands in the feed. The scene gives it this class. */
export const OWN_POST = "article.own";
/** A tested banner in the article. The scene gives its link this class. */
export const OWN_BANNER = "a.own";
export const ARTICLE = { read: "/", go: "/ad/own/", other: "/ad/", more: "/more/" } as const;
export const PROFILE = { page: "/", more: "/more", link: "/link", follow: "/follow", message: "/message", post: "/post/" } as const;
export const SCREENS = { first: "/", screen: "/s/", end: "/end" } as const;
export const missingScreen = (n: number) => `Screen ${n} couldn’t be shown`;

/** What the page at a path was, in the words a report uses. Null for a path the scene doesn't have. The other scenes' are `inboxPage` and `resultsPage`, and `scenePage` asks the right one. */
export function feedPage(path: string): string | null {
  const slide = path.startsWith(FEED.slide) ? path.slice(FEED.slide.length) : "";
  if (slide) return `Picture ${slide}`;
  if (path.startsWith(FEED.other)) return "Another post";
  return { [FEED.list]: "The feed", [FEED.go]: "Opened its link", [FEED.more]: "Read the whole post", [FEED.watch]: "Watched the video", [FEED.sound]: "Watched it with sound", [FEED.like]: "Liked it", [FEED.comment]: "Opened the comments", [FEED.sent]: "Commented on it", [FEED.share]: "Shared it", [FEED.hide]: "Hid it", [FEED.profile]: "Opened its profile" }[path] ?? null;
}
/** `banners` are the numbers of the banners under test. With more than one, each is called by its place among them. */
export function articlePage(path: string, banners: number[]): string | null {
  if (path.startsWith(ARTICLE.go)) return banners.length > 1 ? `Clicked banner ${banners.indexOf(Number(path.slice(ARTICLE.go.length))) + 1 || path.slice(ARTICLE.go.length)}` : "Clicked the banner";
  return path === ARTICLE.read ? "The article" : path.startsWith(ARTICLE.other) ? "Another ad" : path.startsWith(ARTICLE.more) ? "Another story" : null;
}
export function profilePage(path: string): string | null {
  if (path.startsWith(PROFILE.post)) return `Post ${path.slice(PROFILE.post.length)}`;
  return { [PROFILE.page]: "The profile", [PROFILE.more]: "Read the whole bio", [PROFILE.link]: "Opened its link", [PROFILE.follow]: "Followed it", [PROFILE.message]: "Opened a message" }[path] ?? null;
}
export function designPage(path: string): string | null {
  return path === SCREENS.first ? "Screen 1" : path.startsWith(SCREENS.screen) ? `Screen ${path.slice(SCREENS.screen.length)}` : path === SCREENS.end ? "After the last screen" : null;
}

export const MOST_PICTURES = 10, MOST_VIDEO_SECONDS = 60, MOST_FRAMES = 24, MOST_SCREENS = 30;

/**
 * Each feed's limits: `cut` is how many characters show before "more", `most` how many it takes, then the headline, the hashtags and the picture shapes it shows whole.
 * Read on 2026-12-22 from the published specifications of the networks each feed stands for. These weren't confirmed on a network's own page:
 * photo's 1:1 and 1.91:1; work's hashtags; short's cut, most, headline, hashtags and 16:9; video's cut, headline, hashtags and 9:16.
 */
export const POST_LIMITS: Record<FeedStyle, { cut: number; most: number; headline: number; tags: number; shapes: string[] }> = {
  photo: { cut: 125, most: 2200, headline: 40, tags: 30, shapes: ["1:1", "4:5", "1.91:1"] },
  work: { cut: 150, most: 3000, headline: 70, tags: 5, shapes: ["1:1", "1.91:1", "4:5"] },
  short: { cut: 280, most: 280, headline: 70, tags: 2, shapes: ["16:9", "1:1", "1.91:1"] },
  video: { cut: 100, most: 2200, headline: 40, tags: 5, shapes: ["9:16"] },
};

/**
 * The narrowest and the widest picture each feed shows whole, as width over height: its shapes, a phone's own 3:4 in the photo feed, and 3 percent of room.
 * The scene crops what is outside them and the check warns about it, so both say the same.
 */
export function wholeIn(style: FeedStyle): { narrowest: number; widest: number } {
  const all = [...POST_LIMITS[style].shapes, ...(style === "photo" ? ["3:4"] : [])].map((s) => { const [w, h] = s.split(":").map(Number); return w! / h!; });
  return { narrowest: Math.min(...all) * 0.97, widest: Math.max(...all) * 1.03 };
}
/** Whether a feed shows a picture of this size whole, and fills the place it has for one. */
export const shownWhole = (style: FeedStyle, [w, h]: readonly [number, number]): boolean => { const { narrowest, widest } = wholeIn(style); return w / h >= narrowest && w / h <= widest; };

export const BUTTONS = ["Learn more", "Shop now", "Sign up", "Book now", "Download", "Get offer", "Contact us", "Subscribe", "Apply now", "Watch more"] as const;

const clusters = new Intl.Segmenter("en", { granularity: "grapheme" });
/** Length as a person sees it: an emoji is one, whatever it is made of. */
export function graphemes(s: string): number {
  let n = 0;
  for (const _ of clusters.segment(s)) n++;
  return n;
}
/** The first `n` units of a text, as `slice` counts them, but never half an emoji: Claude refuses a request that holds one. */
export const cutUnits = (s: string, n: number): string => s.slice(0, n).replace(/[\uD800-\uDBFF]$/, "");
/** A text without the halves of emoji that a cut somewhere else left in it. */
export const noHalves = (s: string): string => (s.isWellFormed() ? s : s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, ""));
/** The first `n` characters a person sees. */
export function cutText(s: string, n: number): string {
  let out = "", left = n;
  for (const { segment } of clusters.segment(s)) {
    if (left-- <= 0) break;
    out += segment;
  }
  return out;
}
/** What nobody can see, as one space. But the joiners inside a word or an emoji belong to it: without them a cook falls apart into a woman and a pan, and Persian and Bengali words into pieces. */
export const unseen = (t: string) => t.replace(/(?<=[\p{L}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}])([\u200C\u200D])(?=[\p{L}\p{Extended_Pictographic}])|[\s\p{C}]+/gu, (_, joiner?: string) => joiner ?? " ");
/** At most `most` characters, ending on a whole word where one is near, with … in place of the rest. */
export function cutWords(text: string, most: number): string {
  const all = [...text];
  if (all.length <= most) return text;
  const room = all.slice(0, most - 1).join(""), space = room.lastIndexOf(" ");
  return `${(space > room.length * 0.6 ? room.slice(0, space) : room).trimEnd()}…`;
}
/** Whether a text has anything in it a reader could see. Zero-width marks and spaces of any kind aren't. */
export const visible = (text: string): boolean => /[^\p{C}\p{Z}\p{DI}]/u.test(text);
/** The hashtags in a text, also when several are written as one word. A number isn't one, and neither is the end of a word or of a web address. */
export function tagsOf(text: string): string[] {
  const plain = text.replace(/(?:https?:\/\/|www\.)\S+|(?<![\p{L}\p{N}-]\.?)[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+\/\S*/giu, " ");
  return (plain.match(/(?<![\p{L}\p{M}\p{N}_])(?:#\p{L}[\p{L}\p{M}\p{N}_]*)+/gu) ?? []).flatMap((run) => run.match(/#[^#]+/g)!);
}

const SHAPES: Record<string, number> = { "1:1": 1, "4:5": 4 / 5, "9:16": 9 / 16, "16:9": 16 / 9, "1.91:1": 1.91 };
/** The shape a picture is nearest to, or null when none is within 3 percent. */
export function shapeOf(width: number, height: number): string | null {
  const off = (r: number) => Math.abs(width / height / r - 1);
  const near = Object.entries(SHAPES).sort((a, b) => off(a[1]) - off(b[1]))[0]!;
  return off(near[1]) <= 0.03 ? near[0] : null;
}

/** The standard banner sizes, and what each is called. */
export const BANNER_SIZES: Record<string, string> = {
  "300x250": "Medium rectangle", "336x280": "Large rectangle", "728x90": "Leaderboard", "970x250": "Billboard",
  "160x600": "Wide skyscraper", "300x600": "Half page", "320x50": "Mobile banner", "320x100": "Large mobile banner",
};
/** The standard size a banner is, exactly or drawn at double for sharp screens. */
export function slotOf([width, height]: [number, number]): string | null {
  return [`${width}x${height}`, `${width / 2}x${height / 2}`].find((size) => Object.hasOwn(BANNER_SIZES, size)) ?? null;
}

/** The files a scene can show as a picture or play as a video. */
export const isPicture = (mime: string) => /^image\/(png|jpeg|webp|gif)$/.test(mime);
export const isVideo = (mime: string) => /^video\/(mp4|quicktime)$/.test(mime);

const fieldOf = (subject: Subject) => (name: string) => (subject.fields[name] ?? "").trim();
const styleOf = (typed: string): FeedStyle => FEED_STYLES.find((s) => s === typed) ?? "photo";
/** Every picture with its size. The server writes one size per file, in the files' order, and "-" for a file that isn't a picture. */
function picturesOf(subject: Subject): { file: SubjectFile; size: [number, number] | null }[] {
  const sizes = (subject.fields.sizes ?? "").split(",").map((s) => /^\s*([1-9]\d*)x([1-9]\d*)\s*$/.exec(s));
  return subject.files.flatMap((file, i) => (isPicture(file.mime) ? [{ file, size: sizes[i] ? [Number(sizes[i][1]), Number(sizes[i][2])] as [number, number] : null }] : []));
}

export type Post = { style: FeedStyle; sponsored: boolean; name: string; handle: string; text: string; headline: string; button: string; finalUrl: string; pictures: SubjectFile[]; video: SubjectFile | null; sizes: ([number, number] | null)[]; seconds: number | null; captions: string; speech: string; seed: string };
/** A social ad or a social post. */
export function readPost(subject: Subject): Post {
  const field = fieldOf(subject), pictures = picturesOf(subject), seconds = Number(field("seconds"));
  return {
    style: styleOf(field("feed")), sponsored: subject.type === "socialAd", name: field("name") || field("brand"), handle: field("handle"), text: (subject.text ?? "").trim(),
    headline: field("headline"), button: field("button"), finalUrl: field("finalUrl"),
    pictures: pictures.map((p) => p.file), video: subject.files.find((f) => isVideo(f.mime)) ?? null, sizes: pictures.map((p) => p.size),
    seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null, captions: field("captions"), speech: field("speech"), seed: field("seed"),
  };
}

export type Banners = { finalUrl: string; seed: string; banners: { file: SubjectFile; size: [number, number] | null; slot: string | null }[] };
export function readBanner(subject: Subject): Banners {
  const field = fieldOf(subject);
  return { finalUrl: field("finalUrl"), seed: field("seed"), banners: picturesOf(subject).map((p) => ({ ...p, slot: p.size && slotOf(p.size) })) };
}

export type AdPlace = "top" | "side" | "third" | "sixth" | "low" | "foot";
const WIDE = ["728x90", "970x250"], TALL = ["300x600", "160x600", "300x250"], BOX = ["300x250", "336x280"], SMALL = ["320x50", "320x100"];
/** The article's ad places in reading order, and the sizes each one takes. "third" and "sixth" come after those paragraphs, "low" is at the bottom of the side column. */
export const BANNER_PLACES: Record<Device, [AdPlace, string[]][]> = {
  desktop: [["top", WIDE], ["side", TALL], ["third", BOX], ["sixth", BOX], ["low", TALL], ["foot", WIDE]],
  phone: [["top", SMALL], ["third", BOX], ["sixth", BOX], ["foot", SMALL]],
};
/** Made-up ads always on the page, so a tested one never stands alone. */
const OTHER_BANNERS = 2;

/** Every way to put as many of these sizes as fit into the places: for each way, the place of each size, or -1 for one left out. */
function ways(slots: string[], places: string[][]): number[][] {
  const out: number[][] = [], most = places.length - OTHER_BANNERS, at: number[] = [];
  let best = 0;
  const go = (used: number) => {
    if (used + slots.length - at.length < best) return;
    if (at.length === slots.length) {
      if (used > best) { best = used; out.length = 0; }
      out.push([...at]);
      return;
    }
    const slot = slots[at.length]!;
    if (used < most) places.forEach((sizes, p) => { if (sizes.includes(slot) && !at.includes(p)) { at.push(p); go(used + 1); at.pop(); } });
    at.push(-1); go(used); at.pop();
  };
  go(0);
  return out;
}
/**
 * The tested banners one reader is shown, and where. `n` is a banner's place among the subject's files, from 1. `turn` is which of the test's people it is, from 0 (adShown's).
 * Each reader takes the way used least so far, so every banner is in each of its places equally often, and so are the ones left out when a set is too big for one page.
 * A tie goes to what every second reader has had least, because computers and phones often take turns and only one of them shows a given size.
 */
export function bannersPlaced(subject: Subject, device: Device, turn = 0): { n: number; slot: string; place: AdPlace }[] {
  const { banners, seed } = readBanner(subject), places = BANNER_PLACES[device], sizes = places.map(([, s]) => s);
  const own = banners.flatMap((b) => (b.slot && sizes.some((s) => s.includes(b.slot!)) ? [{ n: subject.files.indexOf(b.file) + 1, slot: b.slot }] : []));
  const all = ways(own.map((b) => b.slot), sizes), from = [...seed].reduce((h, c) => (h * 31 + c.codePointAt(0)!) % 9973, 7) % all.length;
  // How often each banner has been in each place (0 is left out), for even turns and for odd ones.
  const width = places.length + 1, counts = [0, 1].map(() => Array<number>(own.length * width).fill(0));
  for (let t = 0; ; t++) {
    const mine = counts[t % 2]!, others = counts[1 - (t % 2)]!;
    let pick = all[from]!, least = Infinity;
    for (let k = 0; k < all.length; k++) {
      const way = all[(from + k) % all.length]!;
      let cost = 0;
      way.forEach((p, i) => { const at = i * width + p + 1; cost += 1001 * mine[at]! + 1000 * others[at]!; });
      if (cost < least) { least = cost; pick = way; }
    }
    if (t >= turn) return own.flatMap((b, i) => (pick[i]! < 0 ? [] : [{ ...b, place: places[pick[i]!]![0] }]));
    pick.forEach((p, i) => { mine[i * width + p + 1]!++; });
  }
}
/** The numbers of the tested banners a reader on this device is shown, in the files' order. With more sizes than one page takes, it depends on whose `turn` it is. */
export const bannersShown = (subject: Subject, device: Device, turn = 0): number[] => bannersPlaced(subject, device, turn).map((b) => b.n);

const MOST_POSTS = 6, MOST_GRID = 9;
export type Profile = { style: Exclude<FeedStyle, "video">; name: string; handle: string; category: string; bio: string; link: string; followers: string; avatar: SubjectFile | null; posts: string[]; pictures: SubjectFile[]; seed: string };
export function readProfile(subject: Subject): Profile {
  const field = fieldOf(subject), style = styleOf(field("style")), pictures = picturesOf(subject).map((p) => p.file), named = field("avatar");
  const avatar = (named && pictures.find((f) => f.name === named)) || null;
  return {
    style: style === "video" ? "photo" : style, name: subject.title.trim(), handle: field("handle"), category: field("category"), bio: (subject.text ?? "").trim(), link: field("link"), followers: field("followers"),
    avatar, posts: field("posts").replace(/\r\n?/g, "\n").split(/\n[^\S\n]*\n\s*/).map((p) => p.trim()).filter(Boolean).slice(0, MOST_POSTS), pictures: pictures.filter((f) => f !== avatar).slice(0, MOST_GRID), seed: field("seed"),
  };
}

/** A prototype: the device its screens are for, and its share link when it has one. */
export const readScreens = (subject: Subject): { device: "phone" | "desktop"; link: string | null } => ({ device: subject.fields.device === "phone" ? "phone" : "desktop", link: subject.link?.trim() || null });
