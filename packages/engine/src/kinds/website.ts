import { asksWhy } from "../objections.ts";
import { expecting, firstAsk } from "../promises.ts";
import { opening } from "../prompts.ts";
import { text } from "../types.ts";
import type { Kind } from "./index.ts";

/** Whoever says they'll get it and leaves has not shown whether they can. So they press the button, as most people would. */
const study = text.study.replace("- They don't explore every page", "- When they make up their mind to get, try, order or book it, they press the button for it before they leave, and look at what comes. Someone who would really put it off can say so and go.\n- They don't explore every page");

/** The test climbOS started with: its wording is the engine's own. Since engine 9 its visitors also say what they expect, and at the end whether it was so and what would stop them. */
export const website: Kind = {
  type: "website", noun: "website", plural: "websites", reader: "visitor", readers: "visitors",
  study, studyName: "usability study", act: expecting(text.act), interview: asksWhy(text.interview), expects: true, wants: [],
  // Called through, so the kinds and the prompts can load in either order.
  opening: (setup, situation) => `${opening(setup, situation)}\n\n${firstAsk}`, describe: "You describe websites for a usability study.",
  checks: () => [],
  shows: () => false,
};
