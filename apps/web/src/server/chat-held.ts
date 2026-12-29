// Work that waits in climbOS while a chat app does it on the person's own plan: a desk tool's result and the draft of a brief. What such a kind of work brings, so that chat-jobs.ts can run any of them; the backend's half stands in convex/chatHeld.ts.
import "server-only";
import type { Args } from "@climbos/cloud/client";
import type { Brain, SitePage } from "@climbos/engine";

export type HeldWho = { token: string; team: Args<"web", "teams.get">["team"] };
/** What the job keeps of each kind: the least that tells what it is about. Whatever was read for it is read once, before the job is there. */
export type HeldInputs = { work: { kind: "work"; uuid: string }; brief: { kind: "brief"; host: string; pages: SitePage[] } };
export type HeldKind = keyof HeldInputs;
export type HeldInput = HeldInputs[HeldKind];
export type Held<Input> = {
  /**
   * The work itself, on the very code that climbOS's own Claude goes through. It runs from the start for every question and every answer, so it asks the same for the same input:
   * no chance, no clock, and nothing fetched from outside. `job` holds the work: when something else does by now, it says so.
   */
  run(o: { who: HeldWho; input: Input; job: string; brain: Brain; signal: AbortSignal }): Promise<unknown>;
  /** Keeps the result with the job's own hold, and says in a sentence where it is. The same may come twice. */
  keep(o: { who: HeldWho; input: Input; job: string; value: unknown; /** The chat app that gave the last answer. */ app: string }): Promise<string>;
};
/** Said to a chat app whose work was stopped or taken over meanwhile. */
export const NOT_YOURS = "This is being done another way now. Call next_job.";
/** Whose AI it is, for "How this was made". Every Claude app is Claude. */
export const modelBy = (app: string | null) => (app === null || /^claude/i.test(app) ? "Claude" : app === "ChatGPT" ? app : "An AI model");
