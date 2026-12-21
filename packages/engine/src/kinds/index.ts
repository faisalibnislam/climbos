import type { Check, Setup, Subject, SubjectType } from "../types.ts";
import { website } from "./website.ts";
import { page } from "./page.ts";

/** What a kind of test says and checks: its wording, and the free checks that need no reader. */
export type Kind = {
  type: SubjectType; noun: string; plural: string; reader: string; readers: string;
  /** The study brief every reader gets. */
  study: string;
  opening(setup: Setup, situation: string): string;
  /** The analyst's first line. */
  describe: string;
  checks(subject: Subject): Check[];
  /** Whether the scene can show a file of this type. */
  shows(mime: string): boolean;
};

export const KINDS: Partial<Record<SubjectType, Kind>> = { website, page };

/** A setup with no subject is a website test, so older tests keep working. */
export const kindOf = (setup: Setup): Kind => (setup.subject && KINDS[setup.subject.type]) || website;
