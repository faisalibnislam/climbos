// Planning a run: defaults from the workspace, the model's suggestions (if
// any) merged in and clamped, what to ask the owner, and the estimate.

import { estimateRun, parseParams, type PlanEstimate } from "./engine";
import { missingInputs } from "./inputs";
import type { InputSpec, PlanContext, PlannerSpec, Recipe } from "./types";

export type PlannedRun<P> = {
  params: P;
  /** Params keys the planner guessed and the owner hasn't confirmed. */
  guessed: string[];
  inputs: InputSpec[];
  /** Keys of required inputs still missing before Start. */
  missing: string[];
  estimate: PlanEstimate;
  usedAi: boolean;
};

/** Asks the model to fill a planner spec; resolves null when AI isn't available or failed. */
export type Filler = <P>(spec: PlannerSpec<P>, defaults: P, ctx: PlanContext) => Promise<unknown | null>;

function finish<P>(recipe: Recipe<P>, params: P, guessed: string[], ctx: PlanContext, usedAi: boolean): PlannedRun<P> {
  const inputs = recipe.inputs(params, ctx.facts, guessed);
  return {
    params,
    guessed,
    inputs,
    missing: missingInputs(inputs, params as Record<string, unknown>, ctx.facts).map((s) => s.key),
    estimate: estimateRun(recipe, params, ctx.facts, ctx.now),
    usedAi,
  };
}

export async function planRun<P>(recipe: Recipe<P>, ctx: PlanContext, fill?: Filler): Promise<PlannedRun<P>> {
  const defaults = parseParams(recipe, await recipe.defaults(ctx));
  if (recipe.planner && fill) {
    const answer = await fill(recipe.planner, defaults, ctx).catch(() => null);
    if (answer) {
      const applied = recipe.planner.apply(answer, defaults);
      const r = recipe.params.safeParse(applied.params);
      if (r.success) return finish(recipe, r.data, applied.guessed, ctx, true);
    }
  }
  return finish(recipe, defaults, [], ctx, false);
}

/** The owner changed some inputs: merge, clamp, re-read the workspace if the recipe wants, and estimate again. */
export async function replanRun<P>(recipe: Recipe<P>, params: P, patch: Record<string, unknown>, guessed: readonly string[], ctx: PlanContext): Promise<PlannedRun<P>> {
  let next = parseParams(recipe, { ...(params as Record<string, unknown>), ...patch });
  if (recipe.refresh) next = parseParams(recipe, await recipe.refresh(next, ctx));
  // Anything the owner saw and saved counts as confirmed.
  const stillGuessed = guessed.filter((k) => !(k in patch));
  return finish(recipe, next, stillGuessed, ctx, false);
}

/** Recomputes inputs and the estimate for stored params (e.g. when connections changed). */
export function describeRun<P>(recipe: Recipe<P>, params: unknown, guessed: readonly string[], ctx: Pick<PlanContext, "facts">): PlannedRun<P> {
  const p = parseParams(recipe, params);
  return finish(recipe, p, [...guessed], { ...ctx, data: NO_DATA, now: new Date() }, false);
}

const NO_DATA = {
  stalledDeals: async () => [],
  prospects: async () => [],
  clients: async () => [],
  journeyAudience: async () => ({ matched: 0, eligible: 0, already: 0, complaints: 0, booked: 0, blocked: [], store: null }),
};
