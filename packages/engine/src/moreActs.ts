// What people did in a sequence, on a shelf, with an answer and with a reply. Only the start of a sequence’s next day so far; Task 2 fills the rest.
import type { Setup, Visit } from "./types.ts";

/** Where a reader who closed the inbox goes next, and what they are told there. Null when no day is left for them. */
export const seriesNext: (setup: Setup, visit: Visit) => { path: string; told: string } | null = () => null;
