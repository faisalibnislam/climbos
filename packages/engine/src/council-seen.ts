// What the Design council looks at: pictures of screens, and what stands on them where climbOS opened the page itself.
// The runner writes these down (apps/runner/src/look.ts and walk.ts) and the council reads them.
import type { Usage } from "./claude.ts";

/** Shares of the picture, 0 to 1, from its top left corner. */
export type Box = { x: number; y: number; w: number; h: number };
/** Something that can be seen on a picture. `size` is how large its letters are, in the page's own pixels. `contrast` is that of its letters against what is behind them, to one decimal and never rounded up. Either is left out where it couldn't be measured for sure. */
export type Thing = { text: string; kind: "text" | "button" | "link" | "field" | "image"; box: Box; size?: number; contrast?: number };
export type Seen = { /** S1, S2… */ id: string; device: "desktop" | "phone" | "picture"; /** Of the picture, in its own pixels. */ width: number; height: number; at: "top" | "down" | "menu" | "step"; step?: { n: number; url: string; did: string; answered: string }; things?: Thing[] };

/** The most things that are written down for one picture, and the most letters of each. */
export const MOST_THINGS = 120, THING_LETTERS = 80;
/** The most steps of one walk, the opening of the address included, and the longest it may take, in milliseconds. */
export const WALK_STEPS = 12, WALK_LONGEST = 240_000;
/** What one guide is sent to do. `model` is who the guide is; without it, the one that plays visitors unless a team chose another. */
export type WalkAsk = { url: string; task: string; device: "desktop" | "phone"; team?: string; model?: string };
/** What a walk took of Claude, in tokens. `charged` is what the books have charged for it already, in micro-dollars, or null when that isn't known. */
export type Used = Usage & { requests: number; charged: number | null };
export type Walked = { steps: { n: number; url: string; title: string; did: string; answered: string; /** Base64. */ jpeg: string; width: number; height: number; things: NonNullable<Seen["things"]> }[]; ended: "done" | "stopped" | "stuck" | "limit"; why: string; used: Used };
