// What a list calls a test, what kind it is, and how far it is.
import type { Answer } from "./call";
import { togetherName } from "./together";
import type { SubjectType } from "@climbos/engine";
import { rowLook } from "./row-look";
import { typeLook } from "./type-looks";

export type Test = Answer<"projects.tests">["tests"][number];

/** What a row says a test is. Emails and search ads are compared in two or three versions on one website, so theirs names neither. */
export const kindOf = (t: Test) => (t.pair ? togetherName(t.relation) ? togetherName(t.relation)! : t.relation === "versions" && t.subject ? "Versions" : `${t.relation === "versions" ? "Two versions" : "Compared"}${t.other ? ` with ${t.other}` : ""}` : t.retest ? "Retest of a problem" : t.battle ? "Competitor battle" : t.condition ? "Trial conditions" : t.copy ? (t.kind === "quick" ? "Quick check, saved copy" : "Saved copy") : t.kind === "quick" ? "Quick check" : t.siteAs ? typeLook(t.siteAs as SubjectType).title : "Full test");
export const STATUS: Record<Test["status"], string> = { queued: "Waiting to start", running: "Running", paused: "Paused", finished: "", failed: "Didn’t finish", interrupted: "Stopped" };

/** How far a landing page test is once its ad test has finished: a pair is one row, and the row's own status is the ad's. Null when nothing is left to do. */
export function pageNow(t: Pick<Test, "status" | "page">): { text: string; going: boolean } | null {
  const p = t.status === "finished" ? t.page : null;
  if (!p || !["queued", "running", "paused"].includes(p.status)) return null;
  return { text: p.status === "paused" ? "Landing page paused" : p.status === "queued" && !p.done ? "Landing page waiting to start" : `Landing page: ${p.done} of ${p.visitors} done`, going: p.status !== "paused" };
}

/** What a test is when nobody and nothing has named it: a running one, or one that didn't finish. */
export const plainName = (t: Test) => (t.audience && !t.pair ? `${kindOf(t)} with ${t.audience}` : kindOf(t));
/** The name a person gave it, what is tested, or its worst problem in a few words. The report's headline is a sentence, too long for a list. */
export const nameOfTest = (t: Test): string => t.name ?? ownName(t);
export const ownName = (t: Test): string => rowLook(t).title || (t.pair ? null : t.short) || plainName(t);
