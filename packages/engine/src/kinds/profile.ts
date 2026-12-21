import { isPicture, PLACE, readProfile } from "../post.ts";
import { socialChecks } from "../socialChecks.ts";
import { text } from "../types.ts";
import { reworded, situated, socialHabit, studyOf, wordsFor } from "./words.ts";
import type { Kind } from "./index.ts";

const ofProfile = wordsFor("profile", "on");
const interview = reworded(text.interview, ofProfile);
interview.input_schema.properties.would_return.description = "How likely they are to come back to this profile. 1 is never, 3 is maybe, 5 is certainly";
interview.input_schema.properties.intent.description = "Whether they would follow, send a message or open the link";

/** A social profile, as someone who looked it up sees it. They know what they are looking at, so nothing is kept for the closing questions. */
export const profile: Kind = {
  type: "profile", noun: "profile", plural: "profiles", reader: "visitor", readers: "visitors",
  study: studyOf("looking at a social profile, for a profile study", `How real people look at a profile
- They decide within a few seconds whether this is who they were looking for.
- They read the name, the picture and the first line of the description, then glance at the latest posts.
- They follow when it is clear what they would get. They leave when they can't tell what the account is for.
- They don't follow to be polite, and they don't try to help the study.`, ofProfile),
  studyName: "profile study", act: reworded(text.act, ofProfile), interview, wants: ["media"], scene: "profile",
  parts: ["bio", "posts", "address"],
  caveat: "Simulated visitors are good at finding problems. They don’t predict follower growth.",
  says: {
    technology: ["You find apps hard and don't know many common symbols, such as a three-line menu icon.", "You manage the apps you know, but unusual layouts and jargon slow you down.", "You find your way around most apps without trouble.", "You know how social apps work and check who is behind an account."],
    trust: ["You trust accounts easily.", "You trust an account that looks decent.", "You want signs that an account is real before you trust it.", "You are suspicious of every account until it proves itself."],
    it: "this profile", media: socialHabit,
  },
  opening: (setup, situation) => {
    const seen = setup.subject && readProfile(setup.subject);
    return situated(setup.mode, situation, `You heard of ${seen?.name ? `“${seen.name}”` : "someone"} and looked them up on ${seen ? PLACE[seen.style] : "a social app"}. This is their profile. Decide for yourself whether they are worth following or contacting.`);
  },
  reason: "to have heard of this account and look it up",
  describe: "You describe social profiles for a profile study.",
  checks: (subject) => socialChecks(subject),
  shows: isPicture,
};
