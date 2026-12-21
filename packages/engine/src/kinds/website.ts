import { opening } from "../prompts.ts";
import { text } from "../types.ts";
import type { Kind } from "./index.ts";

/** The test climbOS started with: its wording is the engine's own, unchanged. */
export const website: Kind = {
  type: "website", noun: "website", plural: "websites", reader: "visitor", readers: "visitors",
  study: text.study, opening, describe: "You describe websites for a usability study.",
  checks: () => [],
  shows: () => false,
};
