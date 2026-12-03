// Parity fixtures for this area of @climbos/runs (runs-content.json) and its part of the scenario world.

import type { Fake, Seed } from "./index";

/** The fake world's fields for this area, from the JSON seed. */
export function seedContent(_s: Seed): Record<string, unknown> {
  return {};
}

/** This area's view of the world after a scenario. */
export function snapshotContent(_f: Fake, _out: Record<string, unknown>): void {}

export const FUNCTIONS: Record<string, (input: never) => unknown> = {};
