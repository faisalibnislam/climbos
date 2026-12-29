// What each type of test is called in the app, its icon, and the words its report uses. Later types come from the engine's KINDS and only need a line here.
export { rowLook } from "./row-look";
import { createContext, useContext } from "react";
import { hostOf, isPicture, kindFor, isVideo, kindOf, KINDS, MOST_SHOTS, SERIES, startable, type Run, type Setup, type SubjectType } from "@climbos/engine";
import { EMAILS, MAX_SIZE, mimeOf, MOST_FILES } from "@climbos/cloud/uploads";
import type { IconName } from "@/ui/icons";
import { isPaper, ONE_FILE } from "./doc-words";
import { HEIC } from "./look";
import { typeLook } from "./type-looks";
import { CLIP_FILES, LISTING_FILES } from "./more-words";
import { emptyFile } from "./empty-file";

export { typeLook };
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Every type the New test page offers, website first: those that can be started. */
export const TYPES = (Object.keys(KINDS) as SubjectType[]).filter((id) => startable(id)).map((id) => ({ id, ...typeLook(id) }));

/** The picker's groups, in the order people look for them. A type nobody has placed yet comes last, under More. */
const GROUPS: [title: string, types: SubjectType[]][] = [
  ["Websites", ["website", "page", "prototype", "appListing"]], ["Email", ["newsletter", "coldEmail", "sequence", "productEmail"]], ["Ads and social", ["searchAd", "socialAd", "banner", "socialPost", "profile", "youtube"]],
  ["Documents", ["deck", "proposal", "onePager", "pressRelease", "jobPost"]], ["Jobs and career", ["application", "cv", "portfolio"]], ["Everyday", ["message", "speech", "fundraiser", "invitation"]], ["Writing", ["story", "script", "videoScript", "article"]], ["Video and audio", ["video", "song", "spoken", "audioAd"]], ["Ideas and names", ["look", "idea", "shelf"]], ["Brand and support", ["brandVoice", "support", "aiAnswer"]],
];
export const TYPE_GROUPS = [...GROUPS, ["More", TYPES.map((t) => t.id).filter((id) => !GROUPS.some(([, all]) => all.includes(id)))] as [string, SubjectType[]]]
  .map(([title, ids]) => ({ title, types: ids.flatMap((id) => TYPES.filter((t) => t.id === id)) })).filter((g) => g.types.length);
/** What most people test, shown first. */
const COMMON: SubjectType[] = ["website", "coldEmail", "newsletter", "socialAd", "deck", "page"];
/** The tabs over the types: the common ones, then every group. */
export const TYPE_TABS = [{ title: "Popular", types: COMMON.flatMap((id) => TYPES.filter((t) => t.id === id)) }, ...TYPE_GROUPS];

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
export function refuseFile(file: { name: string; size: number; type: string }, count: number, type: SubjectType, /** The types of the files it has already. */ have: string[] = [], /** What was chosen in the form, where a type is met in more ways than one. */ fields: Record<string, string> = {}): string | null {
  const mime = mimeOf(file.name, file.type);
  const kind = kindFor({ type, fields });
  if (kind.inbox) {
    if (!EMAILS.includes(mime)) return notShown(type);
    if (type === "sequence" && count >= SERIES.most) return `A sequence takes up to ${SERIES.most} emails.`;
    if (type !== "sequence" && count >= 1) return "An email test takes one file. Remove the other one first.";
    if (file.size > MOST_EMAIL) return `${file.name} is over 10 MB. An email can be 10 MB at most.`;
    return emptyFile(file);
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
  return emptyFile(file);
}

/** Who takes part, in the type's own words: visitors for a website, readers for a page. */
export function wordsOf(setup: Pick<Setup, "subject">) {
  const k = kindOf(setup as Setup);
  return { one: k.reader, many: k.readers, One: capital(k.reader), Many: capital(k.readers) };
}

/** A tab's id is what addresses, comments and the Mac app's menu carry, so an id stays when its title changes. */
const TABS = ["overview", "findings", "visitors", "pages", "grade", "compare"] as const;
/** The combined report of several audiences keeps groups and checks as tabs of their own. */
const STUDY_TABS = ["overview", "findings", "visitors", "groups", "technical", "compare"] as const;
export type Tab = (typeof TABS)[number] | (typeof STUDY_TABS)[number];
/** The tabs of a battle: its groups are too small to compare, nothing was measured, and it has no grade to hold against another. */
const BATTLE_TABS: readonly Tab[] = ["overview", "findings", "visitors"];
/** The report's tabs. A test of something other than a website has readers (or the like) and checks, not visitors and technical checks. */
export function reportTabs(setup: Pick<Setup, "subject" | "quick" | "battle">): { id: Tab; title: string }[] {
  const kind = kindOf(setup as Setup), site = kind.type === "website";
  return (setup.battle ? BATTLE_TABS : TABS).filter((t) => !setup.quick || t === "overview" || t === "visitors").map((id) => ({ id, title: titles(site || kind.type === "page" || kind.type === "prototype" || isPaper(kind.type))[id] }));
}
/** What a kind with one screen shows, such as an email or an ad, isn't pages. */
const titles = (pages: boolean): Record<Tab, string> => ({ overview: "Summary", findings: "Problems", visitors: "People", groups: "Groups", pages: pages ? "Pages" : "Content", grade: "Grade", technical: "Checks", compare: "Compare" });
export const studyTabs = (): { id: Tab; title: string }[] => STUDY_TABS.map((id) => ({ id, title: titles(true)[id] }));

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
