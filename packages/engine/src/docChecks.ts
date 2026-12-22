// The free checks of a deck, a proposal, a one-pager, a job post and a press release. Empty until Task 3.
import type { DocFacts } from "./doc.ts";
import type { Check, Subject } from "./types.ts";

export const docChecks = (_subject: Subject, _facts?: DocFacts): Check[] => [];
export const jobChecks = (_subject: Subject): Check[] => [];
export const pressChecks = (_text: string, _subjectLine: string): Check[] => [];
