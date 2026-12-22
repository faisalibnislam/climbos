import { title, type Check, type Leave, type Part, type Setup, type Subject, type SubjectType, type text } from "../types.ts";
import type { LikelyVisit } from "../claude.ts";
import type { Says, Want } from "../prompts.ts";
import { website } from "./website.ts";
import { page } from "./page.ts";
import { coldEmail, newsletter, pressRelease } from "./email.ts";
import { searchAd } from "./searchAd.ts";
import { socialAd, socialPost } from "./social.ts";
import { banner } from "./banner.ts";
import { profile } from "./profile.ts";
import { prototype } from "./prototype.ts";
import { deck, onePager, proposal } from "./docs.ts";
import { jobPost } from "./job.ts";

/** The scenes of social ads, posts, banners, profiles and prototypes, and those of documents and job posts. Each group has its own forms, start and report. */
export type SocialScene = "feed" | "article" | "profile" | "screens";
export type DocScene = "slides" | "paper" | "board";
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
  /** The scene that draws it: a feed, an article with ad places, a profile, screens to click through, slides, pages of paper, or a job site. */
  scene?: SocialScene | DocScene;
  /** The most actions one visit takes. 30 when missing. */
  steps?: number;
  /** What one action costs a reader's patience, as a share of what it costs on a website. 1 when missing. Turning a slide is cheaper than reading a new page. */
  pace?: number;
  /** What a reader is told when `steps` ends the visit. Without it, that they've had enough. */
  timeUp?: string;
  /** One or two sentences for the report's writer on what the study made, so no finding is about it. */
  made?(subject: Subject): string;
  /** Whether this subject is played on the open web, from its link, and not in a scene. */
  live?(subject: Subject): boolean;
  /** Each reader sees their own combination, so their browser is told who they are. */
  rotates?: boolean;
  /** What readers call the thing under test when they may miss it, because it sits among others. Missing for a kind whose readers know what they are looking at, or that counts what they open. */
  hidden?: "ad" | "post";
  /** What to look for on the screen, as a selector, to know whether someone ever reached the thing under test. Only kinds that can be left before reaching it have one. */
  own?: string;
  /** What the closing questions are about, said only once the visit is over, so nobody is told beforehand what is being tested. On its own it doesn't make a kind `hidden`. */
  closing?(subject: Subject): string;
  /** One more line for whoever writes the readers' reasons to come. */
  arrives?(subject: Subject): string;
  /** What that reason is for, such as "to be scrolling right now". */
  reason?: string;
  /** The parts the analyst places each finding in. */
  parts?: readonly Part[];
  /** The reports' line on what simulated readers can't tell. */
  caveat?: string;
  /** Some readers read in dark mode. */
  dark?: boolean;
};

export const KINDS: Partial<Record<SubjectType, Kind>> = { website, page, newsletter, coldEmail, searchAd, socialAd, socialPost, banner, profile, prototype, deck, proposal, onePager, pressRelease, jobPost };

const DOC_SCENES: readonly string[] = ["slides", "paper", "board"] satisfies DocScene[];
export const docScene = (type?: SubjectType): DocScene | undefined => { const s = type && KINDS[type]?.scene; return s && DOC_SCENES.includes(s) ? (s as DocScene) : undefined; };
export const socialScene = (type?: SubjectType): SocialScene | undefined => { const s = type && KINDS[type]?.scene; return s && !DOC_SCENES.includes(s) ? (s as SocialScene) : undefined; };

/** Kinds that have their words but can't be started yet. New test, the API, the MCP and the assistant offer none of them. Whoever adds a kind's start takes it out of here. */
export const COMING: readonly SubjectType[] = [];
/** The document tests. A Mac app plays them only when it says so, and none of them has a task. */
export const DOCUMENTS: readonly SubjectType[] = ["deck", "proposal", "onePager", "pressRelease", "jobPost"];
export const isDocument = (type?: string): boolean => DOCUMENTS.includes(type as SubjectType);
/** Whether a test of this type can be started. */
export const startable = (type: string): type is SubjectType => Object.hasOwn(KINDS, type) && !COMING.includes(type as SubjectType);

/** What readers call what they may or may not have noticed. Null for a kind that hides nothing. */
export const hiddenAs = (k: Kind): "ad" | "post" | null => k.hidden ?? null;

/** Whether a visit can end at climbOS's own limit on steps without being told as giving up: a document without a clock of its own, or a job site. */
export const byLimit = (kind: Kind): boolean => !kind.timeUp && (kind.scene === "slides" || kind.scene === "paper" || kind.scene === "board");
/** Why a visit ended, in a few words. A limit of the study's own never reads as someone being in a hurry. */
export const leaveTitle = (setup: Setup, reason: Leave): string => (reason === "time_up" && byLimit(kindOf(setup)) ? "The study’s step limit ended the visit" : title("leave", reason));
/** A setup with no subject is a website test, so older tests keep working. */
export const kindOf = (setup: Setup): Kind => (setup.subject && KINDS[setup.subject.type]) || website;

/** The most actions one visit takes when its kind doesn't say. */
export const MOST_STEPS = 30;
/** About how many steps patience lasts someone of middling patience at a website's pace. */
const PATIENT_STEPS = 14;
/**
 * How long a visit is likely to be, for the cost shown before a test: what patience allows at the kind's pace, up to its limit on steps.
 * Undefined for a kind that sets neither, whose cost is a website's.
 */
export function likelyVisit(setup: { subject?: Pick<Subject, "type"> }): LikelyVisit | undefined {
  const { steps, pace } = (setup.subject && KINDS[setup.subject.type]) || website;
  return steps || pace ? { steps: Math.min(steps ?? MOST_STEPS, Math.round(PATIENT_STEPS / (pace ?? 1))) } : undefined;
}
