// The run engine: estimates a recipe's plan and executes it step by step.
//
// Execution is resumable. After every step the state (cursor, outputs) is
// saved, so a run paused for the owner (NeedInput), stopped by a worker
// shutdown or retried after a failure carries on from the step it was on.
// Params always go through the recipe's schema again, so stored params can't
// smuggle in anything the schema doesn't allow.

import { actionFor } from "./actions";
import { initialState, readState, type RunState } from "./state";
import { NeedInput, type ActionContext, type Estimate, type FixBrief, type InputSpec, type NewItem, type PlanFacts, type Recipe, type RunInfo, type RunServices, type StepSpec } from "./types";

export type StepEstimate = Estimate & { id: string; action: string };

export type PlanEstimate = {
  steps: StepEstimate[];
  credits: number;
  aiCredits: number;
  /** What Start reserves: AI credits are free on the workspace's own key. */
  reserve: number;
  seconds: number;
  /** True when anything waits in Approvals. */
  approval: boolean;
};

/** The estimate as stored on playbook_runs.estimate (snake_case keys the database reads). */
export function storedEstimate(e: PlanEstimate) {
  return {
    credits: e.credits,
    ai_credits: e.aiCredits,
    reserve: e.reserve,
    seconds: e.seconds,
    approval: e.approval,
    steps: e.steps.map((s) => ({ id: s.id, action: s.action, text: s.text, credits: s.credits, seconds: s.seconds, ...(s.approval ? { approval: true } : {}) })),
  };
}

/** Validates params with the recipe's schema; throws with a plain message when they don't fit. */
export function parseParams<P>(recipe: Recipe<P>, params: unknown): P {
  const r = recipe.params.safeParse(params);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new Error(`These settings don't work${first ? `: ${first.path.join(".") || "value"} ${first.message.toLowerCase()}` : ""}.`);
  }
  return r.data;
}

/** The steps a recipe runs for these params, each checked against its action's schema. */
export function stepsOf<P>(recipe: Recipe<P>, params: P): { spec: StepSpec; params: unknown }[] {
  return recipe.steps(params).map((spec) => {
    const action = actionFor(spec.action);
    const r = action.params.safeParse(spec.params);
    if (!r.success) throw new Error(`Step ${spec.id} (${spec.action}) has settings that don't fit: ${r.error.issues[0]?.message ?? "invalid"}.`);
    return { spec, params: r.data };
  });
}

export function estimateRun<P>(recipe: Recipe<P>, params: P, facts: PlanFacts, now?: Date): PlanEstimate {
  const steps = stepsOf(recipe, params).map(({ spec, params: p }) => ({ id: spec.id, action: spec.action, ...actionFor(spec.action).estimate(p, { facts, now }) }));
  const credits = steps.reduce((n, s) => n + s.credits, 0);
  const aiCredits = steps.reduce((n, s) => n + s.aiCredits, 0);
  return {
    steps,
    credits,
    aiCredits,
    reserve: credits - (facts.ownAiKey ? aiCredits : 0),
    seconds: steps.reduce((n, s) => n + s.seconds, 0),
    approval: steps.some((s) => s.approval),
  };
}

export type RunStore = {
  /** Saves the state after each step (and when pausing). */
  save(state: RunState): Promise<void>;
  /** Records one thing the run made. */
  record(item: NewItem): Promise<void>;
};

export type ExecuteDeps = {
  services: RunServices;
  store: RunStore;
  /** Overall progress: the step's label, a detail, and the run's percent. */
  progress?: (stage: string, detail?: string, percent?: number) => void;
  now?: () => Date;
  signal?: AbortSignal;
};

export type ExecuteResult =
  | { status: "done"; state: RunState }
  | { status: "needs_input"; state: RunState; waiting: InputSpec }
  | { status: "failed"; state: RunState; error: string }
  /** The worker is shutting down: carry on later from state.cursor. */
  | { status: "stopped"; state: RunState };

/**
 * Runs a recipe's steps from the stored cursor. `labels` are the preview
 * lines (estimate texts), used as the live stage names.
 */
export async function executeRun<P>(recipe: Recipe<P>, rawParams: unknown, run: RunInfo, stored: unknown, deps: ExecuteDeps): Promise<ExecuteResult> {
  const now = deps.now ?? (() => new Date());
  const params = parseParams(recipe, rawParams);
  const steps = stepsOf(recipe, params);
  const state: RunState = stored ? readState(stored, steps.map((s) => s.spec.id)) : initialState(steps.map((s) => s.spec.id));
  state.waiting = null;
  // Weights for the overall percent: each step's estimated time (at least one second).
  const weights = steps.map(({ spec, params: p }) => Math.max(1, actionFor(spec.action).estimate(p, { facts: EMPTY_FACTS }).seconds));
  const total = weights.reduce((a, b) => a + b, 0);
  const before = (i: number) => weights.slice(0, i).reduce((a, b) => a + b, 0);
  const labels = steps.map(({ spec, params: p }) => actionFor(spec.action).estimate(p, { facts: EMPTY_FACTS }).text);

  for (let i = state.cursor; i < steps.length; i++) {
    if (deps.signal?.aborted) {
      await deps.store.save(state);
      return { status: "stopped", state };
    }
    const { spec, params: p } = steps[i]!;
    const action = actionFor(spec.action);
    const step = state.steps[i]!;
    step.status = "running";
    step.startedAt ??= now().toISOString();
    delete step.error;
    const label = labels[i]!;
    deps.progress?.(label, undefined, (before(i) / total) * 100);
    const ctx: ActionContext = {
      run,
      services: deps.services,
      outputs: state.outputs,
      answers: state.answers,
      record: (item) => deps.store.record(item),
      progress: (detail, percent) => deps.progress?.(label, detail, ((before(i) + (weights[i]! * Math.max(0, Math.min(100, percent ?? 50))) / 100) / total) * 100),
      ask: <T,>(input: InputSpec): T => {
        if (input.key in state.answers) return state.answers[input.key] as T;
        throw new NeedInput({ ...input, phase: "run" });
      },
      now,
      ...(deps.signal ? { signal: deps.signal } : {}),
    };
    try {
      const result = await action.run(p, ctx);
      state.outputs[spec.id] = result.output;
      if (result.briefs?.length) state.briefs = [...state.briefs, ...result.briefs].slice(0, 20);
      step.status = "done";
      step.summary = result.summary.slice(0, 300);
      step.finishedAt = now().toISOString();
      state.cursor = i + 1;
      await deps.store.save(state);
    } catch (e) {
      if (e instanceof NeedInput) {
        step.status = "pending";
        state.waiting = e.spec;
        await deps.store.save(state);
        return { status: "needs_input", state, waiting: e.spec };
      }
      const message = e instanceof Error ? e.message : String(e);
      step.status = "failed";
      step.error = message.slice(0, 300);
      step.finishedAt = now().toISOString();
      await deps.store.save(state);
      return { status: "failed", state, error: message };
    }
  }
  deps.progress?.("Finished", undefined, 100);
  return { status: "done", state };
}

/** Facts for weighting and labels inside a run, where the preview's facts aren't needed. */
const EMPTY_FACTS: PlanFacts = {
  workspace: { id: "", name: "", slug: "" },
  profile: { website: null, businessModel: null, offerings: null, customers: null, locations: [], goal: null },
  leadTargets: { categories: [], locations: [] },
  connections: {},
  ownAiKey: false,
  recommendation: null,
  auditItems: [],
  counts: { companies: 0, contactsWithEmail: 0, openDeals: 0 },
};

/** Credits to give back when a run ends: what was reserved and not used. */
export function refundFor(reserved: number, used: number): number {
  return Math.max(0, Math.floor(reserved) - Math.max(0, Math.floor(used)));
}

/** The briefs a run produced, for the result page. */
export const briefsOf = (state: RunState | null): FixBrief[] => state?.briefs ?? [];
