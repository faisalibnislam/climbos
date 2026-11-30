// The run state machine and the state a run keeps between steps
// (playbook_runs.status and playbook_runs.state). The database functions in
// supabase/migrations/20261130180000_make_it_happen.sql enforce the same
// transitions; tests/make_it_happen.test.ts checks the two agree.

import type { FixBrief, InputSpec, RunStatus } from "./types";

/** Which status may follow which. */
export const TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  // Start (queued), a checklist run (running), or cancel.
  draft: ["queued", "running", "cancelled"],
  queued: ["running", "failed", "cancelled"],
  // Paused for the owner, finished, failed, or put back after a worker shutdown.
  running: ["needs_input", "done", "failed", "queued"],
  needs_input: ["queued", "cancelled"],
  // Undo removes what it made.
  done: ["undone"],
  // Try again from the failed step, or undo what the earlier steps made.
  failed: ["queued", "undone"],
  cancelled: ["undone"],
  undone: [],
};

export function canMove(from: RunStatus, to: RunStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Throws when the move isn't allowed. */
export function move(from: RunStatus, to: RunStatus): RunStatus {
  if (!canMove(from, to)) throw new Error(`A run can't go from ${from} to ${to}.`);
  return to;
}

/** Statuses where the run's work is over and its credits are settled. */
export const FINISHED: readonly RunStatus[] = ["done", "failed", "cancelled", "undone"];

/** Statuses where the worker owns the run. */
export const ACTIVE: readonly RunStatus[] = ["queued", "running"];

export type StepStatus = "pending" | "running" | "done" | "failed";

export type StepState = {
  id: string;
  status: StepStatus;
  summary?: string;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
};

export type RunState = {
  /** The next step to run. */
  cursor: number;
  steps: StepState[];
  /** Each finished step's output, by step id. */
  outputs: Record<string, unknown>;
  /** The owner's answers to mid-run questions, by input key. */
  answers: Record<string, unknown>;
  /** The question the run is waiting on (status needs_input). */
  waiting: InputSpec | null;
  briefs: FixBrief[];
  /** Checklist runs: which steps the owner ticked. */
  checked?: boolean[];
};

export function initialState(stepIds: readonly string[]): RunState {
  return { cursor: 0, steps: stepIds.map((id) => ({ id, status: "pending" })), outputs: {}, answers: {}, waiting: null, briefs: [] };
}

/** A stored state, read defensively (older or partial rows). */
export function readState(raw: unknown, stepIds: readonly string[]): RunState {
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<RunState>;
  const known = new Map((Array.isArray(s.steps) ? s.steps : []).map((x) => [x.id, x]));
  const steps = stepIds.map((id) => known.get(id) ?? { id, status: "pending" as const });
  const cursor = Math.max(0, Math.min(steps.length, Number.isInteger(s.cursor) ? (s.cursor as number) : 0));
  return {
    cursor,
    steps,
    outputs: s.outputs && typeof s.outputs === "object" ? s.outputs : {},
    answers: s.answers && typeof s.answers === "object" ? s.answers : {},
    waiting: s.waiting ?? null,
    briefs: Array.isArray(s.briefs) ? s.briefs : [],
    ...(Array.isArray(s.checked) ? { checked: s.checked.map(Boolean) } : {}),
  };
}
