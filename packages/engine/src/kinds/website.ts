import { opening } from "../prompts.ts";
import { text } from "../types.ts";
import type { Kind } from "./index.ts";

/** The test climbOS started with: its wording is the engine's own, unchanged. */
export const website: Kind = {
  type: "website", noun: "website", plural: "websites", reader: "visitor", readers: "visitors",
  study: text.study, studyName: "usability study", act: text.act, interview: text.interview, wants: [],
  // Called through, so the kinds and the prompts can load in either order.
  opening: (setup, situation) => opening(setup, situation), describe: "You describe websites for a usability study.",
  checks: () => [],
  shows: () => false,
};
