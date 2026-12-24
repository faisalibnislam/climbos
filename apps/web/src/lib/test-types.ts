// What each type of test is called in the app, its icon, and the words its report uses. Later types come from the engine's KINDS and only need a line here.
import { createContext, useContext } from "react";
import { hostOf, isPicture, isVideo, kindOf, KINDS, MOST_SHOTS, SERIES, startable, type Run, type Setup, type SubjectType } from "@climbos/engine";
import { EMAILS, MAX_SIZE, mimeOf, MOST_FILES } from "@climbos/cloud/uploads";
import type { IconName } from "@/ui/icons";
import { DOC_SHOWS, DOC_TITLES, isPaper, ONE_FILE } from "./doc-words";
import { HEIC } from "./look";
import { CLIP_FILES, LISTING_FILES } from "./more-words";

type Look = { title: string; note: string; icon: IconName; /** The note under its name in the picker, short enough for one line. */ short?: string; /** What its scene can show, for refusals. */ shows?: string };
const LOOKS: Partial<Record<SubjectType, Look>> = {
  website: { title: "Website", note: "Visitors explore your website", short: "Visitors explore it", icon: "globe" },
  page: { title: "Page", note: "Readers read pasted text, a PDF or a picture", short: "Text, PDF or picture", icon: "file-lines", shows: "PDFs, pictures and pasted text" },
  newsletter: { title: "Newsletter", note: "Readers find it in their inbox", short: "Found in an inbox", icon: "newspaper", shows: ".eml or .html files, or pasted text" },
  coldEmail: { title: "Cold email", note: "The people you target find it in a busy work inbox", short: "In a work inbox", icon: "paper-plane", shows: ".eml or .html files, or pasted text" },
  searchAd: { title: "Search ad", note: "Searchers meet it on a results page among other ads", short: "On a results page", icon: "rectangle-ad" },
  socialAd: { title: "Social ad", note: "Viewers meet it in a feed between other posts", short: "In a feed", icon: "bullhorn", shows: "pictures, or one MP4 or MOV video" },
  socialPost: { title: "Social post", note: "Viewers scroll past it, stop, like, comment or share", short: "Met while scrolling", icon: "hashtag", shows: "pictures, or one MP4 or MOV video" },
  banner: { title: "Banners", note: "Readers meet them in the ad places of an article", short: "Beside an article", icon: "image", shows: "pictures (PNG, JPEG, WebP or GIF)" },
  profile: { title: "Profile", note: "Visitors decide whether to follow", short: "Would they follow?", icon: "circle-user", shows: "pictures (PNG, JPEG, WebP or GIF)" },
  prototype: { title: "Prototype", note: "Visitors click through a design before it is built", short: "A design to click", icon: "pen-ruler", shows: "pictures or a PDF of the screens" },
  deck: { title: DOC_TITLES.deck, note: "Readers flip through your slides", short: "Flipped through", icon: "presentation-screen", shows: DOC_SHOWS.deck },
  proposal: { title: DOC_TITLES.proposal, note: "People with a say in the decision read it", short: "Read for a decision", icon: "file-signature", shows: DOC_SHOWS.proposal },
  onePager: { title: DOC_TITLES.onePager, note: "Readers skim it for half a minute", short: "Skimmed quickly", icon: "file", shows: DOC_SHOWS.onePager },
  pressRelease: { title: "Press release", note: "Journalists find it in their inbox", short: "Sent to journalists", icon: "tower-broadcast", shows: ".eml or .html files, or pasted text" },
  jobPost: { title: "Job post", note: "Job seekers meet it among other posts", short: "On a job site", icon: "briefcase" },
  sequence: { title: "Email sequence", note: "Readers get the emails over several days", short: "Over several days", icon: "envelopes-bulk", shows: ".eml or .html files" },
  productEmail: { title: "Product email", note: "It arrives at the moment it would", short: "Welcome or receipt", icon: "envelope-circle-check", shows: ".eml or .html files, or pasted text" },
  appListing: { title: "App listing", note: "Shoppers meet it among other apps", short: "Among other apps", icon: "mobile-screen", shows: "pictures (PNG, JPEG, WebP or GIF)" },
  youtube: { title: "Video title and thumbnail", note: "Viewers pick from a screen of videos", short: "On a video screen", icon: "circle-play", shows: "one picture and one MP4 or MOV video" },
  aiAnswer: { title: "AI answer", note: "What an AI assistant says when buyers ask", short: "When buyers ask it", icon: "message-bot" },
  brandVoice: { title: "Brand voice", note: "Customers read several pieces for a change of voice", short: "Pieces side by side", icon: "feather" },
  support: { title: "Support replies", note: "The customer who asked reads the reply", short: "Read by customers", icon: "headset" },
};
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const typeLook = (type: SubjectType): Look => LOOKS[type] ?? { title: capital(KINDS[type]?.noun ?? type), note: "", icon: "file-lines" };
/** Every type the New test page offers, website first: those that can be started. */
export const TYPES = (Object.keys(KINDS) as SubjectType[]).filter((id) => startable(id)).map((id) => ({ id, ...typeLook(id) }));

/** The picker's groups, in the order people look for them. A type nobody has placed yet comes last, under More. */
const GROUPS: [title: string, types: SubjectType[]][] = [
  ["Websites", ["website", "page", "prototype", "appListing"]], ["Email", ["newsletter", "coldEmail", "sequence", "productEmail"]], ["Ads and social", ["searchAd", "socialAd", "banner", "socialPost", "profile", "youtube"]],
  ["Documents", ["deck", "proposal", "onePager", "pressRelease", "jobPost"]], ["Brand and support", ["brandVoice", "support", "aiAnswer"]],
];
export const TYPE_GROUPS = [...GROUPS, ["More", TYPES.map((t) => t.id).filter((id) => !GROUPS.some(([, all]) => all.includes(id)))] as [string, SubjectType[]]]
  .map(([title, ids]) => ({ title, types: ids.flatMap((id) => TYPES.filter((t) => t.id === id)) })).filter((g) => g.types.length);
/** What most people test, shown first. */
const COMMON: SubjectType[] = ["website", "coldEmail", "newsletter", "socialAd", "deck", "page"];
/** The tabs over the types: the common ones, then every group. */
export const TYPE_TABS = [{ title: "Popular", types: COMMON.flatMap((id) => TYPES.filter((t) => t.id === id)) }, ...TYPE_GROUPS];

/** How a test row in a list looks: its type's icon, and for anything but a website, the type and its own title. */
export function rowLook(t: { subject: string | null; title: string | null }): { icon: IconName; type: string | null; title: string | null } {
  if (!t.subject) return { icon: typeLook("website").icon, type: null, title: null };
  const look = typeLook(t.subject as SubjectType);
  return { icon: look.icon, type: look.title, title: t.title };
}

/** Why a file can't be used by this type, said plainly. */
export const notShown = (type: SubjectType) => `A ${typeLook(type).title} test can show ${typeLook(type).shows ?? "only some files"}. Upload one of those instead.`;
/** Older office files, those that can hold macros, and other apps' own: none of them can be read. */
const UNREADABLE = /\.(?:pptm?|docm?|key|pages|odp)$/i;
/** The biggest email the server reads, in bytes. */
const MOST_EMAIL = 10 * 1024 * 1024;
/**
 * Why a file can't be added, before it uploads, or null. `count` is how many the test has already.
 * A browser often gives an .eml no type, so its name says what it is, as on the server. An email test takes one .eml or .html file.
 */
export function refuseFile(file: { name: string; size: number; type: string }, count: number, type: SubjectType, /** The types of the files it has already. */ have: string[] = []): string | null {
  const mime = mimeOf(file.name, file.type);
  if (KINDS[type]?.inbox) {
    if (!EMAILS.includes(mime)) return notShown(type);
    if (type === "sequence" && count >= SERIES.most) return `A sequence takes up to ${SERIES.most} emails.`;
    if (type !== "sequence" && count >= 1) return "An email test takes one file. Remove the other one first.";
    if (file.size > MOST_EMAIL) return `${file.name} is over 10 MB. An email can be 10 MB at most.`;
    return null;
  }
  if (isPaper(type)) {
    if (count >= 1) return `${ONE_FILE} Remove the other one first.`;
    if (UNREADABLE.test(file.name)) return `${file.name} can’t be read here. Save it as a PDF, or as .pptx or .docx.`;
  }
  const scene = KINDS[type]?.scene;
  if (KINDS[type]?.shows("image/jpeg") && (/^image\/hei[cf]/.test(mime) || /\.hei[cf]$/i.test(file.name))) return HEIC(file.name);
  if (scene === "feed" && KINDS[type]!.shows(mime) && (count >= MOST_FILES || (isVideo(mime) ? count > 0 : have.some(isVideo)))) return "A post can show one video, or up to 10 pictures.";
  if (scene === "article" && count >= 6 && isPicture(mime)) return "Add 1 to 6 banners.";
  if (scene === "profile" && count >= 9 && isPicture(mime)) return "A profile can show its 9 latest pictures.";
  if (scene === "screens" && mime === "application/pdf" && have.includes(mime)) return "A prototype can have one PDF at most.";
  if (type === "appListing" && count > MOST_SHOTS && isPicture(mime)) return LISTING_FILES;
  if (type === "youtube" && ((isVideo(mime) && have.some(isVideo)) || (isPicture(mime) && have.some(isPicture)))) return `${CLIP_FILES} Remove the other one first.`;
  if (count >= MOST_FILES) return `A test can have at most ${MOST_FILES} files.`;
  if (!KINDS[type]?.shows(mime)) return notShown(type);
  if (file.size > MAX_SIZE) return `${file.name} is over 25 MB. Files can be 25 MB at most.`;
  return null;
}

/** Who takes part, in the type's own words: visitors for a website, readers for a page. */
export function wordsOf(setup: Pick<Setup, "subject">) {
  const k = kindOf(setup as Setup);
  return { one: k.reader, many: k.readers, One: capital(k.reader), Many: capital(k.readers) };
}

const TABS = ["overview", "findings", "visitors", "groups", "technical", "compare"] as const;
export type Tab = (typeof TABS)[number];
/** The report's tabs. A test of something other than a website has readers (or the like) and checks, not visitors and technical checks. */
export function reportTabs(setup: Pick<Setup, "subject" | "quick">): { id: Tab; title: string }[] {
  const kind = kindOf(setup as Setup), site = kind.type === "website";
  const words: Record<Tab, string> = { overview: "Overview", findings: "Findings", visitors: capital(kind.readers), groups: "Groups", technical: site ? "Technical" : "Checks", compare: "Compare" };
  return TABS.filter((t) => !setup.quick || t === "overview" || t === "visitors").map((id) => ({ id, title: words[id] }));
}

export type Words = ReturnType<typeof wordsOf>;
/** The words of the report on screen, for parts that don't hold the run. A website's words when nothing says otherwise. */
export const KindWords = createContext<Words | null>(null);
export const useWords = (): Words => useContext(KindWords) ?? wordsOf({});

/** The host a stored test belongs to. A test of something other than a website plays on a private scene address, so only the stored host names its brand. */
export const RunHost = createContext<string | null>(null);
export function useRunHost(run: Run): string | null {
  const stored = useContext(RunHost);
  return stored ?? (run.setup.subject ? null : hostOf(run.setup.url));
}
