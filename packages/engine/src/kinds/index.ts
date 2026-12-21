import type { Check, Part, Setup, Subject, SubjectType, text } from "../types.ts";
import type { Says, Want } from "../prompts.ts";
import { website } from "./website.ts";
import { page } from "./page.ts";
import { coldEmail, newsletter } from "./email.ts";
import { searchAd } from "./searchAd.ts";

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
  inbox?: "personal" | "work";
  /** Drawn on a results page, among other ads and results. */
  serp?: boolean;
  /** Each reader sees their own combination, so their browser is told who they are. */
  rotates?: boolean;
  /** What the closing questions are about, said only once the visit is over, so nobody is told beforehand what is being tested. */
  closing?(subject: Subject): string;
  /** One more line for whoever writes the readers' reasons to come. */
  arrives?(subject: Subject): string;
  /** The parts the analyst places each finding in. */
  parts?: readonly Part[];
  /** The reports' line on what simulated readers can't tell. */
  caveat?: string;
  /** Some readers read in dark mode. */
  dark?: boolean;
};

export const KINDS: Partial<Record<SubjectType, Kind>> = { website, page, newsletter, coldEmail, searchAd };

/** A setup with no subject is a website test, so older tests keep working. */
export const kindOf = (setup: Setup): Kind => (setup.subject && KINDS[setup.subject.type]) || website;
