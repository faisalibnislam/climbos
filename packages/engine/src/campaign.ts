// An ad, its page and what comes after, played by the same people.
import type { Run, Setup } from "./types.ts";

/** The setup of the next step, for the people who went on from the one before. Unchanged until Task 13. */
export const campaignSetup: (setup: Setup, before: Run) => Setup = (setup) => setup;
