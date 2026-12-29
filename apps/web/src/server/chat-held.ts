// Work that waits in climbOS while a chat app does it on the person's own plan: a desk tool's result, the draft of a brief, a review by the marketing critics and a question to one of them. What such a kind of work brings, so that chat-jobs.ts can run any of them; the backend's half stands in convex/chatHeld.ts.
import "server-only";
import type { Args } from "@climbos/cloud/client";
import type { Brain, SitePage } from "@climbos/engine";

export type HeldWho = { token: string; team: Args<"web", "teams.get">["team"] };
/** What the job keeps of each kind: the least that tells what it is about. Whatever was read for it is read once, before the job is there. */
export type HeldInputs = { work: { kind: "work"; uuid: string }; brief: { kind: "brief"; host: string; pages: SitePage[] }; review: { kind: "review"; uuid: string }; asked: { kind: "asked"; /** Of the review. */ uuid: string; id: string; /** The questions this one goes on from. Others may get their answer while it waits, and then it would become another question. */ before: string[] } };
export type HeldKind = keyof HeldInputs;
export type HeldInput = HeldInputs[HeldKind];
export type Held<Input> = {
  /**
   * The work itself, on the very code that climbOS's own Claude goes through. It runs from the start for every question and every answer, so it asks the same for the same input:
   * no chance, no clock, and nothing fetched from outside. `job` holds the work: when something else does by now, it says so.
   */
  run(o: { who: HeldWho; input: Input; job: string; brain: Brain; signal: AbortSignal; /** The chat app that gives the answers. */ app: string; /** Gives over what is kept on the way, such as one critic's answer: nothing more is said to the chat app until that is done. */ soon: (kept: Promise<unknown>) => void }): Promise<unknown>;
  /** Keeps the result with the job's own hold, and says in a sentence where it is. The same may come twice. */
  keep(o: { who: HeldWho; input: Input; job: string; value: unknown; /** The chat app that gave the last answer. */ app: string }): Promise<string>;
};
/** What the backend calls it. */
export const heldId = (i: HeldInput) => (i.kind === "brief" ? i.host : i.kind === "asked" ? `${i.uuid}:${i.id}` : i.uuid);
/** Said to a chat app whose work was stopped or taken over meanwhile. */
export const NOT_YOURS = "This is being done another way now. Call next_job.";
/** Whose AI it is, for "How this was made". Every Claude app is Claude. */
export const modelBy = (app: string | null) => (app === null || /^claude/i.test(app) ? "Claude" : app === "ChatGPT" ? app : "An AI model");
/** The same for a review, in which several may have had a part. "climbOS" is its own Claude, and null means nobody but that. */
export function modelsBy(made: readonly string[] | null): string {
  const all = [...new Set((made ?? ["climbOS"]).map((x) => modelBy(x === "climbOS" ? null : x)))];
  return all.map((x, n) => (n ? x.replace(/^An /, "an ") : x)).join(" and ");
}
