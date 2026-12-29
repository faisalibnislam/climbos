// What the New test forms hold for a social ad, a post, banners, a profile and a prototype: why a test can't start yet, what is sent when it does,
// and the form for testing one again. No React here. The sentences are the server's own (social-start.ts), for everything that needs no network.
import { BANNER_SIZES, bannersShown, cutText, FEED_STYLES, fillAd, graphemes, hostOf, isVideo, KINDS, slotOf, socialScene, unknownCodes, webAddress, type Device, type Devices, type Setup, type Subject, type SubjectType } from "@climbos/engine";
import { cut } from "@climbos/cloud/cut";
import type { Draft, DraftFile, DraftSubject } from "@/screens/app";
import { siteOf } from "./home";
import { ideasForm, isIdeas, versionsIn as ideaVersions } from "./idea-words";
import { isMedia } from "./media-words";
import { isWriting } from "./writing-words";
import { sameVersions } from "./same-versions";

/** The scene of a social ad, a post, a banner, a profile or a prototype. Undefined for anything else, documents included. */
export const sceneOf = socialScene;
/** The types whose versions can be compared in one start, as on the server. */
export const canCompare = (type: SubjectType) => ["socialAd", "socialPost", "banner", "youtube"].includes(type) || isWriting(type) || isMedia(type) || isIdeas(type);
/** The types that open an address on the website, which then names the website by itself. */
export const opensPage = (type: SubjectType) => Boolean(KINDS[type]?.serp) || type === "socialAd" || type === "banner";
export const LETTERS = ["A", "B", "C"] as const;
export const MOST_VERSIONS = LETTERS.length;
/** The longest text, and the longest captions, words said and posts a test takes. */
export const MOST_TEXT = 5000, MOST_LONG = 20_000;

/** The draft's own subject when it is one of these types. */
const own = (d: Draft) => (d.type && d.subject?.type === d.type && sceneOf(d.type) ? d.subject : undefined);
/** The added versions of the type shown. Other types keep theirs in the same list. */
export const versionsOf = (d: Draft): DraftSubject[] => (d.type && canCompare(d.type) && (!isIdeas(d.type) || d.subject?.type !== d.type || ideaVersions(d.type, ideasForm(d.subject))) ? (d.versions ?? []).filter((v) => v.type === d.type) : []);
/** The draft with version `n` of a type changed, or taken out when `change` gives null. */
export function withVersion(d: Draft, type: DraftSubject["type"], n: number, change: (v: DraftSubject) => DraftSubject | null): DraftSubject[] {
  let at = -1;
  return (d.versions ?? []).flatMap((v) => { if (v.type !== type || ++at !== n) return [v]; const next = change(v); return next ? [next] : []; });
}

const field = (s: DraftSubject, name: string) => (s.fields?.[name] ?? "").trim();
/** Whether a prototype is given as a share link. */
export const byLink = (s: DraftSubject) => field(s, "from") === "link";
export const styleOf = (s: DraftSubject) => field(s, "style") || "photo";
/** The files the test would show. A form keeps the others, such as a photo grid put aside while another feed is looked at. */
export const usedFiles = (s: DraftSubject): DraftFile[] =>
  sceneOf(s.type) === "screens" && byLink(s) ? [] : sceneOf(s.type) === "profile" && styleOf(s) !== "photo" ? s.files.filter((f) => f.key === s.fields?.avatar) : s.files;
export const hasVideo = (s: DraftSubject) => s.files.some((f) => !f.refused && isVideo(f.mime));

/** What a banner's size is called, such as "Leaderboard, 728 × 90". */
export function sizeName([w, h]: [number, number]): string {
  const slot = slotOf([w, h]);
  return slot ? `${BANNER_SIZES[slot]}, ${slot.replace("x", " × ")}` : `Not a standard size, ${w} × ${h}`;
}
/** Which devices a set of banners has a size for. Null while a size isn't known. */
function bannerFits(s: DraftSubject): Device[] | null {
  if (!s.files.length || s.files.some((f) => f.refused || !f.pixels)) return null;
  const subject: Subject = { type: "banner", title: "", files: s.files.map((f) => ({ name: f.name, mime: f.mime, size: f.size, asset: f.key })), fields: { sizes: s.files.map((f) => f.pixels!.join("x")).join(",") } };
  return (["phone", "desktop"] as const).filter((device) => bannersShown(subject, device).length > 0);
}
/** The devices every version of a banner set fits. Null while a size isn't known. */
function sharedFits(d: Draft): Device[] | null {
  const all = [own(d)!, ...versionsOf(d)].map(bannerFits);
  return all.some((x) => !x) ? null : (["phone", "desktop"] as const).filter((x) => all.every((f) => f!.includes(x)));
}
/** The devices a test plays on. `why` is there when what is tested leaves no choice. */
export function playsOn(d: Draft): { devices: Devices; why?: string } {
  const s = own(d), scene = s && sceneOf(s.type);
  if (d.type === "message" && d.subject?.type === "message" && d.subject.fields?.form !== "email") return { devices: "phone", why: "It comes in on their phone." };
  if (scene === "feed" && field(s!, "feed") === "video") return { devices: "phone", why: "A vertical video feed is only on phones." };
  if (scene === "screens") return { devices: field(s!, "device") === "phone" ? "phone" : "desktop", why: "Set by what the screens are for." };
  if (scene === "article") { const fits = sharedFits(d); if (fits?.length === 1) return { devices: fits[0]!, why: `These sizes are only shown on ${fits[0] === "phone" ? "phones" : "computers"}.` }; }
  return { devices: d.devices };
}

/** Why the files can't be used yet, apart from waiting for them. */
const filesWhy = (files: DraftFile[]) => (files.some((f) => f.refused) ? "Remove the files that can’t be used." : files.some((f) => f.error) ? "Try the failed uploads again, or remove them." : null);
const tooLong = (s: DraftSubject, name: string, words: string) => (field(s, name).length > MOST_LONG ? `The ${words} are over 20,000 characters.` : null);
/** What is wrong with one version's own text and files. */
function contentWhy(s: DraftSubject): string | null {
  const scene = sceneOf(s.type), files = usedFiles(s), text = s.text.trim(), broken = filesWhy(files);
  if (broken) return broken;
  if (scene === "feed") {
    const ad = s.type === "socialAd", videos = files.filter((f) => isVideo(f.mime)).length;
    if (!files.length && (ad || !text)) return ad ? "An ad needs a picture or a video." : "Add a picture, a video or some text.";
    if (videos > 1 || (videos && files.length > 1) || files.length > 10) return "A post can show one video, or up to 10 pictures.";
    if (graphemes(text) > MOST_TEXT) return "The text is over 5,000 characters.";
    return videos ? (tooLong(s, "captions", "captions") ?? tooLong(s, "speech", "words said")) : null;
  }
  if (scene === "article") {
    if (files.length < 1 || files.length > 6) return "Add 1 to 6 banners.";
    return files.every((f) => f.pixels && !slotOf(f.pixels)) ? "None of these is a standard banner size. Use 300×250, 336×280, 728×90, 970×250, 160×600, 300×600, 320×50 or 320×100." : null;
  }
  if (scene === "profile") {
    if (!s.title.trim()) return "Type the name on the profile.";
    if (!text && !files.length && (styleOf(s) === "photo" || !field(s, "posts"))) return `Add a description or some ${styleOf(s) === "photo" ? "pictures" : "posts"}.`;
    return graphemes(text) > MOST_TEXT ? "The description is over 5,000 characters." : styleOf(s) === "photo" ? null : tooLong(s, "posts", "posts");
  }
  if (byLink(s)) { const link = s.link?.trim() ?? ""; return !link ? "Paste the share link." : webAddress(link) ? null : "Check the share link."; }
  if (!files.length) return "Upload the screens or give a share link.";
  return files.filter((f) => f.mime === "application/pdf").length > 1 ? "A prototype can have one PDF at most." : null;
}
/** What a version shows, to tell whether two are the same. */
const shownBy = (s: DraftSubject, first: DraftSubject) => { const { title: _, files, ...rest } = sentOf(s, first); return JSON.stringify([rest, files, s.files.map((f) => f.id ?? f.key)]); };

/** Why a test of one of these types can't start yet, or null: one thing at a time, waiting for uploads last, so the rest can be typed meanwhile. */
export function socialWhy(d: Draft): string | null {
  const s = own(d);
  if (!s) return null;
  const feed = field(s, "feed"), more = versionsOf(d), all = [s, ...more];
  if (sceneOf(s.type) === "feed" && !(FEED_STYLES as readonly string[]).includes(feed)) return "Choose where people see it.";
  for (const [n, v] of all.entries()) { const { left } = fillAd({ type: v.type, title: "", text: v.text, files: [], fields: v.fields ?? {} }, d.blanks?.all), why = contentWhy(v) ?? (left.length ? unknownCodes(v.type, left) : null); if (why) return more.length ? `Version ${LETTERS[n]}: ${why}` : why; }
  // A whole campaign is one website's. Anything else can belong to a project that is only a name.
  const brand = siteOf(d), missing = !brand && d.campaign ? "Type the website this is for." : null;
  if (opensPage(s.type)) {
    const opens = webAddress(field(s, "finalUrl"));
    if (!opens) return s.type === "banner" ? "Type the address the banners open." : "Type the address the ad opens.";
    if (missing) return missing;
    const host = hostOf(opens);
    if (brand && host !== brand && !host.endsWith(`.${brand}`)) return `The ${s.type === "banner" ? "banner" : "ad"}’s address must be on ${brand} or one of its subdomains.`;
  }
  if (missing) return missing;
  const same = sameVersions(all.map((v) => shownBy(v, s)));
  if (same) return same;
  if (s.type === "banner" && sharedFits(d)?.length === 0) return "These versions have no size for the same device. Give each one a size for phones, or each one a size for computers.";
  return all.some((v) => usedFiles(v).some((f) => !f.id)) ? "Wait for the files to finish uploading." : null;
}

/** What a test is called in lists. */
const titleOf = (s: DraftSubject): string => {
  const link = byLink(s) ? webAddress(s.link ?? "") : null, words = s.type === "socialAd" || s.type === "socialPost" ? field(s, "headline") || cutText(s.text.replace(/\s+/g, " ").trim(), 80) : s.title;
  return cut((words.trim() || usedFiles(s)[0]?.name || (link && hostOf(link)) || KINDS[s.type]?.noun || s.type).trim(), 200);
};
export type Sent = { type: DraftSubject["type"]; title: string; text?: string; link?: string; files: string[]; fields?: Record<string, string> };
/** One version as it is sent. Its name, handle, feed and address are the first version's. */
function sentOf(v: DraftSubject, first: DraftSubject): Sent {
  const scene = sceneOf(v.type), files = usedFiles(v).flatMap((f) => (f.id ? [f.id] : [])), text = v.text.trim(), of = (s: DraftSubject, ...names: string[]) => names.map((n) => [n, field(s, n)] as const);
  const video = hasVideo(v), ad = v.type === "socialAd";
  const fields: (readonly [string, string])[] = scene === "feed" ? [...of(first, "feed", "name", "handle", "seed", ...(ad ? ["finalUrl"] : [])), ...(ad ? of(v, "headline", "button") : []), ...(video ? of(v, "captions", "speech") : [])]
    : scene === "article" ? of(first, "finalUrl", "seed")
    : scene === "profile" ? [["style", styleOf(v)], ...of(v, "handle", "category", "link", "followers", "seed"), ["avatar", v.files.find((f) => f.key === v.fields?.avatar)?.id ?? ""], ...(styleOf(v) === "photo" ? [] : of(v, "posts"))]
    : [["device", field(v, "device") === "phone" ? "phone" : "desktop"], ...of(v, "seed")];
  const link = scene === "screens" && byLink(v) ? (webAddress(v.link ?? "") ?? undefined) : undefined;
  return { type: v.type, title: titleOf(v), ...(text && (scene === "feed" || scene === "profile") ? { text } : {}), ...(link ? { link } : {}), files, fields: Object.fromEntries(fields.filter(([, x]) => x)) };
}
export type SocialStart = { url: string; quick?: true; devices: Devices; mode?: "task"; task?: string; subject: Sent; versions?: Sent[] };
/** The parts of tests.start a test of one of these types adds. */
export function socialStart(d: Draft & { subject: DraftSubject }): SocialStart {
  const s = d.subject, more = versionsOf(d), task = sceneOf(s.type) === "screens" ? field(s, "task") : "";
  return { url: d.address, quick: d.kind === "quick" || undefined, devices: playsOn(d).devices, ...(task ? { mode: "task" as const, task } : {}), subject: sentOf(s, s), ...(more.length ? { versions: more.map((v) => sentOf(v, s)) } : {}) };
}

/** What climbOS adds when such a test starts. The person typed the rest. `seed` stays, so people meet it among the same other posts. */
const ADDED = ["sizes", "seconds", "videoSize", "brand", "landing", "landingTitle", "landingText", "stoodIn"];
/** "Test again": the form with what was typed and the same files. */
export function socialAgain({ subject: s, mode, task }: Pick<Setup, "mode" | "task"> & { subject: Subject }): DraftSubject {
  const sizes = (s.fields.sizes ?? "").split(",").map((x) => /^(\d+)x(\d+)$/.exec(x.trim()));
  const files = s.files.map((f, i): DraftFile => ({ key: f.asset, id: f.asset, name: f.name, mime: f.mime, size: f.size, progress: 1, ...(sizes[i] ? { pixels: [Number(sizes[i][1]), Number(sizes[i][2])] as [number, number] } : {}) }));
  const fields = Object.fromEntries(Object.entries(s.fields).filter(([k]) => !ADDED.includes(k))), avatar = fields.avatar && files.find((f) => f.name === fields.avatar)?.key;
  if (avatar) fields.avatar = avatar; else delete fields.avatar;
  if (KINDS[s.type]?.scene === "screens") { if (s.link) fields.from = "link"; if (mode === "task" && task) fields.task = task; }
  return { type: s.type, title: s.title, text: s.text ?? "", files, ...(s.link ? { link: s.link } : {}), fields };
}
