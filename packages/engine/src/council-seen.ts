// What the runner is asked for and gives back when it looks for the Design council (apps/runner/src/look.ts and walk.ts). What a picture and a thing on it are stands in council-parts.ts.
import type { Usage } from "./claude.ts";
import type { Seen } from "./council-parts.ts";

/** The most things that are written down for one picture, and the most letters of each. */
export const MOST_THINGS = 120, THING_LETTERS = 80;
/** The most steps of one walk, the opening of the address included, and the longest it may take, in milliseconds. */
export const WALK_STEPS = 12, WALK_LONGEST = 240_000;
/** What one guide is sent to do. `model` is who the guide is; without it, the one that plays visitors unless a team chose another. */
export type WalkAsk = { url: string; task: string; device: "desktop" | "phone"; team?: string; model?: string };
/** What a walk took of Claude, in tokens. `charged` is what the books have charged for it already, in micro-dollars, or null when that isn't known. */
export type Used = Usage & { requests: number; charged: number | null };
export type Walked = { steps: { n: number; url: string; title: string; did: string; answered: string; /** Base64. */ jpeg: string; /** In CSS pixels. */ width: number; height: number; things: NonNullable<Seen["things"]> }[]; ended: "done" | "stopped" | "stuck" | "limit"; why: string; /** Claude failed or the credit ended on the way: these are the steps until then, and the task isn't done. */ error?: { code: string; message: string }; used: Used };
