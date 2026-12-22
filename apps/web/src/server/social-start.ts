// Starting a social ad, post, banner, profile or prototype test, in two steps. `socialChecked` refuses what can't be tested, reading only
// the team's own files. `socialFetched` then opens the one page outside: the ad's landing page or the prototype's share link. Nothing here is paid for.
import "server-only";
import { randomBytes } from "node:crypto";
import { BANNER_PLACES, BANNER_SIZES, bannersShown, BUTTONS, FEED_STYLES, graphemes, hostOf, isPicture, isPrivate, isVideo, KINDS, MOST_PICTURES, readBanner, readPost, webAddress, type Device, type Devices, type Kind, type Subject, type SubjectFile } from "@climbos/engine";
import { PICTURE, pictureSize, videoInfo, videoRefusal, videoSize } from "@climbos/scenes";
import { oneLine } from "@/lib/subject-lines";
import { landingFields } from "./ad-start";
import { CloudError } from "./cloud";
import { anySize, apart, filesOf, millions, readFiles, type Here } from "./files";
import { address, fetchPublic, type Refused } from "./link";
import type { StartInput } from "./tests";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
type Scene = NonNullable<Kind["scene"]>;
type Asked = NonNullable<StartInput["subject"]>;
/** What was asked for, once tests.ts has checked its form. */
export type Shape = { s: Asked; ids: string[]; text?: string };

/** What each test may be told. `sizes`, `seconds`, `videoSize`, `brand` and the landing fields are set here when it starts. */
const FIELDS: Record<Scene, string[]> = {
  feed: ["feed", "name", "handle", "headline", "button", "finalUrl", "captions", "speech", "seed"],
  article: ["finalUrl", "seed"],
  profile: ["style", "handle", "category", "link", "followers", "avatar", "posts", "seed"],
  screens: ["device", "seed"],
};
const PICTURES = "PNG, JPEG, WebP or GIF pictures";
/** What each test shows, for someone who gave it another kind of file. */
const SHOWS: Record<Scene, string> = { feed: `${PICTURES}, or one MP4 or MOV video`, article: PICTURES, profile: PICTURES, screens: `${PICTURES}, or a PDF` };
const MOST_TEXT = 5000, MOST_BANNERS = 6;
const NOT_OPENED = "That link didn’t open. Check that anyone with the link can view it, or upload the screens.";
/** How much of a share link's page is read, and how long it may take. */
const MOST_PAGE = 2 * 1024 * 1024, PAGE_SECONDS = 10;
/** Answers that only say something about our reader: it was turned away, asked too often, or the page is over MOST_PAGE. People's browsers may still open it. */
const ONLY_US = [403, 413, 429];

const across = (size: string) => size.replace("x", "×");
const list = (all: string[]) => `${all.slice(0, -1).join(", ")} or ${all.at(-1)}`;

/** The files' sizes, and a video's length, from their own bytes. Refuses a file that isn't what a scene can show. */
async function measured(here: Here, files: SubjectFile[]): Promise<Record<string, string>> {
  const read = files.filter((f) => isPicture(f.mime) || isVideo(f.mime)), bytes = await readFiles(here, read);
  const of = new Map(read.map((f, i) => [f.asset, bytes[i]!])), sizes: string[] = [], video: Record<string, string> = {};
  for (const f of files) {
    const b = of.get(f.asset);
    if (b && isPicture(f.mime)) {
      const size = pictureSize(b, f.mime);
      const real = size ?? anySize(b);
      if (!size && real && Math.max(real.width, real.height) <= PICTURE.side && real.width * real.height > PICTURE.pixels) return bad(`${f.name} is ${Math.ceil((real.width * real.height) / 1_000_000)} million pixels. A picture can be ${millions(PICTURE.pixels)} million at most.`);
      if (!size) return bad(`${f.name} isn’t a picture climbOS can show. Use a PNG, JPEG, WebP or GIF of up to 8,000 pixels a side.`);
      sizes.push(`${size.width}x${size.height}`);
      continue;
    }
    sizes.push("-");
    if (!b) continue;
    const info = videoInfo(b);
    // Some screen recorders write a video in pieces, without its length. A video app saves it whole again.
    if (!info) return bad(`${f.name} couldn’t be read as a video. Use an MP4 or MOV. If it is one, export it again from a video app and upload the new file.`);
    const refused = videoRefusal(info), size = videoSize(b);
    if (refused) return bad(refused);
    video.seconds = String(Math.round(info.seconds * 100) / 100);
    if (size) video.videoSize = `${size.width}x${size.height}`;
  }
  return { ...(sizes.length ? { sizes: sizes.join(",") } : {}), ...video };
}

/** The address an ad or a banner opens, which has to be on the website. */
function opens(typed: string | undefined, brand: string, banner = false): string {
  const url = webAddress(typed ?? "");
  if (!url) return bad(banner ? "Type the address the banners open." : "Type the address the ad opens.");
  const host = hostOf(url);
  if (host !== brand && !host.endsWith(`.${brand}`)) return bad(`The ${banner ? "banner" : "ad"}’s address must be on ${brand} or one of its subdomains.`);
  return url;
}

/** The subject with every check that needs nothing from outside. Its files are the team's own, and their bytes are what they should be. */
export async function socialChecked(here: Here, input: Pick<StartInput, "url" | "devices">, { s, ids, text }: Shape, o: { mac: boolean; seed?: string }): Promise<Subject> {
  const type = s.type as Subject["type"], kind = KINDS[type]!, scene = kind.scene!, given = s.fields ?? {}, known = FIELDS[scene];
  const unknown = Object.keys(given).find((k) => !known.includes(k));
  if (unknown) return bad(`A ${kind.noun} test can’t use ${unknown}. Use ${list(known)}.`);
  if (given.seed !== undefined && !/^[0-9a-f]{8}$/.test(given.seed)) return bad("seed: use 8 hex digits, such as 0a1b2c3d.");
  if (s.link && scene === "feed") return bad(`A ${kind.noun} is its text and files. Leave out the link.`);
  if (s.link && scene === "profile") return bad("A profile is its description and pictures. The web address it shows goes in fields.link.");
  if (scene === "article" && (s.link || text)) return bad("Banners are pictures. Leave out text and links.");
  if (scene === "screens" && text) return bad("A prototype is its screens. Leave out the text.");
  const site = webAddress(input.url);
  if (!site) return bad("That isn’t a web address.");
  const brand = hostOf(site), line = (name: string) => oneLine(given[name] ?? ""), block = (name: string) => (given[name] ?? "").trim();
  const team = async () => {
    const files = await filesOf(here, ids);
    if (files.some((f) => !kind.shows(f.mime))) return bad(`A ${kind.noun} shows ${SHOWS[scene]}. Use one of those instead.`);
    return apart(files);
  };
  let files: SubjectFile[] = [], fields: Record<string, string> = {}, link: string | undefined;

  if (scene === "feed") {
    const ad = type === "socialAd", feed = given.feed ?? "";
    if (!(FEED_STYLES as readonly string[]).includes(feed)) return bad("Choose where people see it.");
    if (!ids.length && (ad || !text)) return bad(ad ? "An ad needs a picture or a video." : "Add a picture, a video or some text.");
    files = await team();
    const videos = files.filter((f) => isVideo(f.mime)).length;
    if (videos > 1 || (videos && files.length > 1) || files.length > MOST_PICTURES) return bad("A post can show one video, or up to 10 pictures.");
    if (graphemes(text ?? "") > MOST_TEXT) return bad("The text is over 5,000 characters.");
    const button = line("button");
    if (button && !(BUTTONS as readonly string[]).includes(button)) return bad("Choose one of the listed buttons.");
    // A post may link anywhere, or nowhere.
    const finalUrl = ad ? opens(given.finalUrl, brand) : block("finalUrl") && (webAddress(given.finalUrl!) ?? bad("finalUrl: use a web address, or leave it out."));
    fields = { feed, name: line("name"), handle: line("handle"), headline: line("headline"), button, finalUrl, captions: block("captions"), speech: block("speech") };
  } else if (scene === "article") {
    if (ids.length < 1 || ids.length > MOST_BANNERS) return bad(`Add 1 to ${MOST_BANNERS} banners.`);
    files = await team();
    fields = { finalUrl: opens(given.finalUrl, brand, true) };
  } else if (scene === "profile") {
    const style = given.style ?? "photo", typed = line("link"), avatar = given.avatar?.trim();
    if (!["photo", "work", "short"].includes(style)) return bad("style: use photo, work or short.");
    if (!text && !ids.length && !block("posts")) return bad(`Add a description or some ${style === "photo" ? "pictures" : "posts"}.`);
    if (graphemes(text ?? "") > MOST_TEXT) return bad("The description is over 5,000 characters.");
    files = await team();
    // By id too: two uploads can share a name, and then one of them is renamed.
    const picture = avatar ? (files.find((f) => f.asset === avatar) ?? files.find((f) => f.name === avatar) ?? bad("avatar: name one of the uploaded pictures.")) : undefined;
    // A link that isn't a web address stays as typed: the free checks say so.
    fields = { style, handle: line("handle"), category: line("category"), link: webAddress(typed) ?? typed, followers: line("followers"), avatar: picture?.name ?? "", posts: block("posts") };
  } else {
    if (s.link && ids.length) return bad("Upload the screens or give a share link, not both.");
    if (!s.link && !ids.length) return bad("Upload the screens or give a share link.");
    const device = given.device ?? (input.devices === "phone" ? "phone" : "desktop");
    if (device !== "phone" && device !== "desktop") return bad("device: use phone or desktop.");
    if (s.link) link = address(s.link, o.mac);
    files = await team();
    if (files.filter((f) => f.mime === "application/pdf").length > 1) return bad("A prototype can have one PDF at most.");
    fields = { device };
  }
  const subject: Subject = {
    type, title: s.title ?? "", ...(text ? { text } : {}), files, ...(link ? { link } : {}),
    fields: { ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v)), ...(await measured(here, files)), seed: o.seed ?? given.seed ?? randomBytes(4).toString("hex"), brand },
  };
  if (scene === "article" && !readBanner(subject).banners.some((b) => b.slot)) return bad(`None of these is a standard banner size. Use ${list(["300x250", "336x280", "728x90", "970x250", "160x600", "300x600", "320x50", "320x100"].filter((x) => x in BANNER_SIZES).map(across))}.`);
  return subject;
}

/** The subject with what the one page outside says: an ad's landing page, which can't stop a start, or a share link, which has to open unless only our reader is kept out. */
export async function socialFetched(subject: Subject, o: { mac: boolean }): Promise<Subject> {
  if (subject.type === "socialAd" || subject.type === "banner") return { ...subject, fields: { ...subject.fields, ...(await landingFields(subject.fields.finalUrl!)) } };
  // An address only the Mac can reach is left to the Mac.
  if (!subject.link || (o.mac && isPrivate(subject.link))) return subject;
  await fetchPublic(subject.link, { allowed: (m) => m === "text/html", most: MOST_PAGE, seconds: PAGE_SECONDS, accept: "text/html" }).catch((e: Refused) => {
    // On a Mac, a name that leads to its own network is the Mac's to open, like a private address.
    if (ONLY_US.includes(e.status ?? 0) || (o.mac && e.inside)) return;
    return bad(NOT_OPENED);
  });
  return subject;
}
/** Both steps for one subject. */
export const socialSubject = async (here: Here, input: Pick<StartInput, "url" | "devices">, shape: Shape, o: { mac: boolean; seed?: string }): Promise<Subject> =>
  await socialFetched(await socialChecked(here, input, shape, o), o);

const fits = (subject: Subject, device: Device) => subject.type !== "banner" || bannersShown(subject, device).length > 0;
/** The devices a test can play on: a vertical video feed is on phones, a prototype on what it is drawn for, and banners where one of them fits. */
export function socialDevices(subject: Subject, asked: Devices): Devices {
  const scene = KINDS[subject.type]?.scene;
  if (scene === "screens") return subject.fields.device === "phone" ? "phone" : "desktop";
  if (scene === "feed") return readPost(subject).style === "video" ? "phone" : asked;
  if (scene === "article") return !fits(subject, "phone") ? "desktop" : !fits(subject, "desktop") ? "phone" : asked;
  return asked;
}
const CALLED: Record<Device, [one: string, all: string]> = { phone: ["a phone", "phones"], desktop: ["a computer", "computers"] };
/** The devices every version can play on. People on a device no banner fits would count as not noticing one, so asking for that device is refused. */
export function sharedDevices(subjects: Subject[], asked: Devices): Devices {
  if (asked !== "mixed" && subjects.some((s) => !fits(s, asked))) {
    const sizes = [...new Set(BANNER_PLACES[asked].flatMap(([, all]) => all))].map(across);
    return bad(`None of ${subjects.length > 1 ? "one version’s" : "these"} banners fits ${CALLED[asked][0]}. Add one of ${list(sizes)}, or test on ${CALLED[asked === "phone" ? "desktop" : "phone"][1]}.`);
  }
  const devices = subjects.reduce((d, s) => socialDevices(s, d), asked);
  if (devices !== "mixed" && subjects.some((s) => !fits(s, devices))) return bad("These versions have no size for the same device. Give each one a size for phones, or each one a size for computers.");
  return devices;
}
