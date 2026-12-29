import { title, type Check, type Leave, type Part, type Setup, type SiteAs, type Subject, type SubjectType, type text, type Visit } from "../types.ts";
import type { LikelyVisit } from "../claude.ts";
import type { Says, Want } from "../prompts.ts";
import { website } from "./website.ts";
import { BATTLE_STEPS, battleKind, FRESH } from "../battle.ts";
import { page } from "./page.ts";
import { coldEmail, newsletter, pressRelease, productEmail, sequence } from "./email.ts";
import { searchAd } from "./searchAd.ts";
import { socialAd, socialPost } from "./social.ts";
import { banner } from "./banner.ts";
import { profile } from "./profile.ts";
import { prototype } from "./prototype.ts";
import { deck, onePager, proposal } from "./docs.ts";
import { jobPost } from "./job.ts";
import { aiAnswer, brandVoice, support } from "./said.ts";
import { appListing, youtube } from "./shelf.ts";
import { article, script, speech, story, videoScript } from "./writing.ts";
import { audioAd, song, spoken, video } from "./media.ts";
import { look } from "./look.ts";
import { idea } from "./idea.ts";
import { shelf } from "./onShelf.ts";
import { application, cv, portfolio } from "./career.ts";
import { fundraiser, fundraiserSite, invitation, message } from "./everyday.ts";
import type { Marks } from "../counted.ts";

/** The scenes of social ads, posts, banners, profiles and prototypes, and those of documents and job posts. Each group has its own forms, start and report. */
export type SocialScene = "feed" | "article" | "profile" | "screens";
export type DocScene = "slides" | "paper" | "board";
/** What people may or may not have noticed: the thing under test, in a word. */
export type Hidden = "ad" | "post" | "app" | "video" | "brand";
/** What a kind of test says and checks: its wording, and the free checks that need no reader. */
export type Kind = {
  type: SubjectType; noun: string; plural: string; reader: string; readers: string;
  /** Where a reader is, when that isn't the thing under test: what they close at the end. Without it, `noun`. */
  place?: string;
  /** The study brief every reader gets. */
  study: string;
  /** What the study is called, such as "usability study". */
  studyName: string;
  /** The tool a reader acts with, and the closing questions. A website's are the engine's own. */
  act: typeof text.act; interview: typeof text.interview;
  /** What a buyer answers when the search is over, before the closing questions. Only a battle has it. */
  choose?: typeof text.battle.choose;
  /** A reader's habits in this kind's words. Without them, a website's. */
  says?: Says;
  /** What a reader is told about their work and media habits, beyond who they are. */
  wants: Want[];
  opening(setup: Setup, situation: string): string;
  /** The analyst's first line. */
  describe: string;
  checks(subject: Subject): Check[];
  /** Whether the scene can show a file of this type. */
  shows(mime: string): boolean;
  /** Drawn in an inbox scene, among other mail of this kind. */
  inbox?: "personal" | "work" | "press";
  /** Drawn on a results page, among other ads and results. */
  serp?: boolean;
  /** The scene that draws it: a feed, an article with ad places, a profile, screens to click through, slides, pages of paper, a job site, or a shelf: an app store's results or a video app's suggestions. */
  scene?: SocialScene | DocScene | "shelf";
  /** The most actions one visit takes. 30 when missing. */
  steps?: number;
  /** What one action costs a reader's patience, as a share of what it costs on a website. 1 when missing. Turning a slide is cheaper than reading a new page. */
  pace?: number;
  /** Its readers are asked at the end what they remember, so its report says what stuck. */
  recalls?: boolean;
  /** What a reader is told when `steps` ends the visit. Without it, that they've had enough. */
  timeUp?: string;
  /** Where a reader who closes the place goes next instead, as a path in the scene, and what they are told there. Null ends the visit. */
  next?(setup: Setup, visit: Visit): { path: string; told: string } | null;
  /** Met part by part, without a browser: the most parts one visit takes, the tool a reader answers each part with, and what they are asked when they first see it among others. The tool's `action` is go_on or leave; it may ask for `want` and `works`. */
  reads?: { steps: number; turn: typeof text.act; first?: string; /** What closing it is called, after "You", such as "skipped the song". Without it, that they closed the place. */ off?: string;
    /** The closing questions aren't among the tools before the end, because they would tell what matters. */ late?: true; /** It has been played once it is over: the closing questions come without it, and people answer from their notes. */ fades?: true;
    /** What someone's notes call the answers to this kind's own questions, by name. An answer without a name here isn't in their notes. */ notes?: Record<string, string>;
    /** Questions that single parts ask in place of `turn`, by the name in `Piece.ask`. Each asks for `comment` and `mood`; without an `action` nobody can leave at it. */ turns?: Record<string, typeof text.act> };
  /** One in how many has their sound off, such as 2 for half of them. Without it, everyone hears what there is to hear. */
  mute?: number;
  /** The most actions before `next` is tried without the reader closing anything. */
  daySteps?: number;
  /** Each person's reason to come is a question, put to an AI assistant before their visit. */
  asks?: boolean;
  /** One or two sentences for the report's writer on what the study made, so no finding is about it. */
  made?(subject: Subject): string;
  /** The kind as this subject is met, when what is in it changes the kind. Null when nothing does. A mark the start leaves in the subject's fields keeps older tests as they were played. */
  as?(subject: Subject): Kind | null;
  /** Whether this subject is played on the open web, from its link, and not in a scene. */
  live?(subject: Subject): boolean;
  /** Shown as a picture or as plain text, so no button or link in it can work. A press on one is written down and costs nothing. */
  still?(subject: Subject): boolean;
  /** Its visitors say at the first screen what they expect, and at the end whether it was so and what would stop them. */
  expects?: true;
  /** Each reader sees their own combination, so their browser is told who they are. */
  rotates?: boolean;
  /** What readers call the thing under test when they may miss it, because it sits among others. Missing for a kind whose readers know what they are looking at, or that counts what they open. */
  hidden?: Hidden;
  /** What to look for on the screen, as a selector, to know whether someone ever reached the thing under test. Only kinds that can be left before reaching it have one. */
  own?: string;
  /** What the closing questions are about, said only once the visit is over, so nobody is told beforehand what is being tested. On its own it doesn't make a kind `hidden`. */
  closing?(subject: Subject): string;
  /** One more line for whoever writes the readers' reasons to come. */
  arrives?(subject: Subject): string;
  /** What that reason is for, such as "to be scrolling right now". */
  reason?: string;
  /** The reason of someone nobody wrote one for. Without it, the scene's own. */
  usual?(subject?: Subject): string;
  /** The parts the analyst places each finding in. */
  parts?: readonly Part[];
  /** The reports' line on what simulated readers can't tell. */
  caveat?: string;
  /** What its ratings and its last question are called, when they ask something of their own. `act` is that question as a heading. */
  named?: Marks & { act: string };
  /** More that only the report's writer is told, such as what may never be judged. */
  tells?(setup: Pick<Setup, "subject">): string[];
  /** Some readers read in dark mode. */
  dark?: boolean;
};

export const KINDS: Partial<Record<SubjectType, Kind>> = { website, page, newsletter, coldEmail, searchAd, socialAd, socialPost, banner, profile, prototype, deck, proposal, onePager, pressRelease, jobPost, sequence, productEmail, appListing, youtube, aiAnswer, brandVoice, support, story, script, videoScript, article, video, song, spoken, audioAd, look, idea, shelf, application, cv, portfolio, message, speech, fundraiser, invitation };
/** The websites people come to for one thing. Each is played as a website, so everything that holds for one holds for it. */
const SITES_AS: Record<SiteAs, Kind> = { portfolio, fundraiser: fundraiserSite };

const SOCIAL_SCENES: readonly string[] = ["feed", "article", "profile", "screens"] satisfies SocialScene[];
/** The scene of a document test. An AI answer, a set of pieces and a support reply are drawn on paper too, but aren't documents someone uploads. */
export const docScene = (type?: SubjectType): DocScene | undefined => (isDocument(type) || type === "cv" ? (KINDS[type!]?.scene as DocScene | undefined) : undefined);
export const socialScene = (type?: SubjectType): SocialScene | undefined => { const s = type && KINDS[type]?.scene; return s && SOCIAL_SCENES.includes(s) ? (s as SocialScene) : undefined; };

/** Kinds that have their words but can't be started yet. New test, the API, the MCP and the assistant offer none of them. Whoever adds a kind's start takes it out of here. */
export const COMING: readonly SubjectType[] = [];
/** Set on a developer's own computer to start them anyway. Read each time, and never at all where there is no `process`, such as in some browsers. */
const early = (): boolean => { try { return process.env.CLIMBOS_COMING === "1"; } catch { return false; } };
/** The kinds met part by part. They need no browser, so the runner never plays them. The engine's index calls it READ_KINDS. */
export const READS: readonly SubjectType[] = (Object.keys(KINDS) as SubjectType[]).filter((type) => KINDS[type]!.reads);
/** The types for jobs and for everyday life, which came together. A Mac app plays them only when it says so, and none of them has a task. */
export const EVERYDAY_TYPES: readonly SubjectType[] = ["application", "cv", "portfolio", "message", "speech", "fundraiser", "invitation"];
export const isEverydayType = (type?: string): boolean => EVERYDAY_TYPES.includes(type as SubjectType);
/** What a website is to whoever opens it, for the types that can be one: a portfolio always is, and a fundraiser when it is given as a link. */
export const siteAsOf = (type?: string): SiteAs | undefined => (type !== undefined && Object.hasOwn(SITES_AS, type) ? (type as SiteAs) : undefined);
/** The kind as a subject with these fields is met. */
export const kindFor = (s: { type: SubjectType; fields?: Record<string, string> }): Kind => kindOf({ subject: { title: "", files: [], type: s.type as Subject["type"], fields: s.fields ?? {} } });
/** The document tests. A Mac app plays them only when it says so, and none of them has a task. */
export const DOCUMENTS: readonly SubjectType[] = ["deck", "proposal", "onePager", "pressRelease", "jobPost"];
export const isDocument = (type?: string): boolean => DOCUMENTS.includes(type as SubjectType);
/** The types that came together after the documents. A Mac app plays them only when it says so, and none of them has a task. */
export const MORE: readonly SubjectType[] = ["sequence", "productEmail", "appListing", "youtube", "aiAnswer", "brandVoice", "support"];
export const isMore = (type?: string): boolean => MORE.includes(type as SubjectType);
/** Uploaded screens of a design, where a click anywhere opens the next one: a click that did something, or a task that got done, says nothing about it. */
export const anyClickLeadsOn = (setup: Pick<Setup, "subject">): boolean => Boolean(setup.subject) && kindOf(setup).scene === "screens" && !kindOf(setup).live?.(setup.subject!);
/** Whether a test of this type can be started. */
export const startable = (type: string): type is SubjectType => Object.hasOwn(KINDS, type) && (!COMING.includes(type as SubjectType) || early());

/** Whether a Competitor Battle can be started. It is a website test, so it isn't in COMING itself: it opens with the shelf, in the same release, as its public page does. */
export const battleReady = (): boolean => startable("shelf");

/** What readers call what they may or may not have noticed. Null for a kind that hides nothing. */
export const hiddenAs = (k: Kind): Hidden | null => k.hidden ?? null;

/** Whether a visit can end at climbOS's own limit on steps without being told as giving up: a battle, a document or any other text without a clock of its own, a job site, a shelf, an inbox met over several days, or a work met part by part. */
export const byLimit = (kind: Kind): boolean => !kind.timeUp && (kind.scene === "slides" || kind.scene === "paper" || kind.scene === "board" || kind.scene === "shelf" || kind.daySteps !== undefined || kind.reads !== undefined || kind.choose !== undefined);
/** What people are doing with a work met part by part, by what they are called: a listener listens. */
export const doingOf = (k: Kind): "reading" | "watching" | "listening" => (/listen/.test(k.reader) ? "listening" : /view|goer/.test(k.reader) ? "watching" : "reading");
/** Why a visit ended, in a few words. A limit of the study's own never reads as someone being in a hurry, and nobody has seen enough of a song. */
export const leaveTitle = (setup: Setup, reason: Leave): string => { const k = kindOf(setup); return reason === "time_up" && byLimit(k) ? "The study’s step limit ended the visit" : reason === "seen_enough" && k.reads ? { reading: "Had read enough", watching: "Had seen enough", listening: "Had heard enough" }[doingOf(k)] : title("leave", reason); };
/** A setup with no subject is a website test, so older tests keep working. A battle is one too, with words of its own. */
export const kindOf = ({ subject, battle, siteAs }: Pick<Setup, "subject" | "battle" | "siteAs">): Kind => { if (battle) return battleKind; if (siteAs && !subject) return SITES_AS[siteAs] ?? website; const kind = subject && KINDS[subject.type]; return kind ? kind.as?.(subject) ?? kind : website; };

/** The most actions one visit takes when its kind doesn't say. */
export const MOST_STEPS = 30;
/** About how many steps patience lasts someone of middling patience at a website's pace. */
const PATIENT_STEPS = 14;
/** An email is opened, read and left in about four actions, as measured in real tests. */
const EMAIL_STEPS = 4, EMAILS = ["coldEmail", "newsletter", "productEmail", "application"];
/**
 * How long a visit is likely to be, for the cost shown before a test: what patience allows at the kind's pace, up to its limit on steps.
 * Undefined for a kind that sets neither, whose cost is a website's.
 */
export function likelyVisit({ subject, battle }: { subject?: Pick<Subject, "type"> & Partial<Pick<Subject, "fields">>; /** How many websites its buyers have to choose from. */ battle?: { sites: readonly unknown[] } }): LikelyVisit | undefined {
  // Each website with the patience left for it, and the look at the list before it.
  if (battle) return { steps: Math.min(BATTLE_STEPS, battle.sites.reduce<number>((n, _, i) => n + 1 + Math.round((PATIENT_STEPS * FRESH[Math.min(i, FRESH.length - 1)]!) / 100), 0)) };
  // A message, a card and a page that raises money are one screen or two.
  if (subject && (EMAILS.includes(subject.type) || (isEverydayType(subject.type) && subject.type !== "cv" && subject.type !== "speech" && subject.type !== "portfolio"))) return { steps: EMAIL_STEPS };
  const { steps, pace } = kindOf({ subject: subject && { title: "", files: [], ...subject, fields: subject.fields ?? {} } });
  return steps || pace ? { steps: Math.min(steps ?? MOST_STEPS, Math.round(PATIENT_STEPS / (pace ?? 1))) } : undefined;
}
