// What a social ad, a post, a set of banners, a profile and a prototype are made of: what a stored subject holds, the limits of each feed, and the paths its scene uses.
// It imports types only, so the kinds, their checks and the scenes can all read it.
import type { Subject, SubjectFile } from "./types.ts";

/** The feeds a post can be met in. They look like no real network. */
export const FEED_STYLES = ["photo", "work", "short", "video"] as const;
export type FeedStyle = (typeof FEED_STYLES)[number];
/** What people are told a feed is. */
export const PLACE: Record<FeedStyle, string> = { photo: "a photo and video app", work: "a professional network", short: "a short-post app", video: "a short-video app" };

/**
 * The scenes' paths. A scene draws them and the engine counts them.
 * Tapping through is /ad/own, as for a search ad. Everything else done to the post is under /own/, so it never counts as a click.
 */
export const FEED = { list: "/", go: "/ad/own", more: "/own/more", watch: "/own/watch", sound: "/own/watch/sound", slide: "/own/slide/", like: "/own/like", comment: "/own/comment", sent: "/own/comment/sent", share: "/own/share", hide: "/own/hide", profile: "/own/profile", other: "/post/" } as const;
export const ARTICLE = { read: "/", go: "/ad/own/", other: "/ad/" } as const;
export const PROFILE = { page: "/", more: "/more", link: "/link", follow: "/follow", message: "/message", post: "/post/" } as const;
export const SCREENS = { first: "/", screen: "/s/", end: "/end" } as const;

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

export const BUTTONS = ["Learn more", "Shop now", "Sign up", "Book now", "Download", "Get offer", "Contact us", "Subscribe", "Apply now", "Watch more"] as const;

const clusters = new Intl.Segmenter("en", { granularity: "grapheme" });
/** Length as a person sees it: an emoji is one, whatever it is made of. */
export function graphemes(s: string): number {
  let n = 0;
  for (const _ of clusters.segment(s)) n++;
  return n;
}
/** The first `n` characters a person sees. */
export function cutText(s: string, n: number): string {
  let out = "", left = n;
  for (const { segment } of clusters.segment(s)) {
    if (left-- <= 0) break;
    out += segment;
  }
  return out;
}
/** The hashtags in a text, also when several are written as one word. A number isn't one, and neither is the end of a word or of a web address. */
export function tagsOf(text: string): string[] {
  const plain = text.replace(/(?:https?:\/\/|www\.)\S+|[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+\/\S*/giu, " ");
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
