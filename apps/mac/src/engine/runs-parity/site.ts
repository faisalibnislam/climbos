// Parity fixtures for this area of @climbos/runs (runs-site.json) and its part of the scenario world.

import type { Fake, Seed } from "./index";

/** Sets this area's part of the fake world from the JSON seed. */
export function seedSite(_f: Fake, _s: Seed): void {}

/** This area's view of the world after a scenario. */
export function snapshotSite(_f: Fake, _out: Record<string, unknown>): void {}

export const FUNCTIONS: Record<string, (input: never) => unknown> = {};
