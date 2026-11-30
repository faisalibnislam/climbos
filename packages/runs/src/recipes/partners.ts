// Recipe for partner-referrals: suggest partner kinds, find candidates with
// Find, the owner confirms, referral codes in Partners, intro emails in one
// approval.

import { z } from "zod";
import { LIMITS } from "../limits";
import { count, line, phrases, prose, url } from "../schemas";
import type { PlanFacts } from "../types";
import { MAILBOX_INPUT, aiPhrases, aiText, applyStrings, defineRecipe, optionsOf, placesFrom } from "./define";

const partnerParams = z.object({
  partnerKinds: phrases(LIMITS.kinds),
  places: phrases(3, 120),
  perSearch: count(5, 30, 15),
  maxPartners: count(1, LIMITS.partners, 8),
  destination: url(),
  angle: prose(LIMITS.angle),
  prefix: line(12, "ref"),
});
export type PartnerParams = z.output<typeof partnerParams>;

/** Businesses that often share customers without competing, by business model. A starting point the owner edits. */
const PARTNER_KINDS: Record<string, string[]> = {
  local_services: ["estate agent", "insurance broker", "accountant"],
  agency: ["web developer", "accountant", "business coach"],
  b2b: ["accountant", "business consultant", "IT support"],
  saas: ["consultancy", "digital agency"],
  ecommerce: ["photographer", "local shop"],
};

export function partnerKindsFor(facts: PlanFacts): string[] {
  return PARTNER_KINDS[facts.profile.businessModel ?? ""] ?? ["accountant", "business consultant"];
}

const prefixFor = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "ref";

export const partnerReferrals = defineRecipe<PartnerParams>({
  key: "partner-referrals",
  title: "Ask partner businesses to refer clients to you",
  params: partnerParams,
  async defaults({ facts }) {
    return partnerParams.parse({ partnerKinds: partnerKindsFor(facts), places: placesFrom(facts, 2), destination: facts.profile.website, prefix: prefixFor(facts.workspace.name) });
  },
  planner: {
    schema: z.object({
      partnerKinds: aiPhrases(4, "Two to four kinds of local business that serve the same customers as this company without competing with it, as typed into a map search (e.g. 'estate agent')."),
      angle: aiText("One sentence for the intro email: why referring clients to each other helps both businesses. No numbers, fees or promises."),
    }),
    instructions: "Suggest which kinds of business would make good referral partners, and the angle for an intro email.",
    apply: (answer, defaults) => applyStrings(answer, defaults, ["partnerKinds", "angle"]),
  },
  inputs(p, facts, guessed) {
    return [
      { key: "partnerKinds", kind: "multi", label: "Kinds of partner", help: "Businesses that serve your customers without competing with you.", options: optionsOf(p.partnerKinds, partnerKindsFor(facts)), allowAdd: true, max: LIMITS.kinds, required: true, guessed: guessed.includes("partnerKinds") || !guessed.length },
      { key: "places", kind: "multi", label: "Where to look", options: optionsOf(p.places, facts.profile.locations), allowAdd: true, max: 3, required: true },
      { key: "maxPartners", kind: "number", label: "Partners to set up, at most", min: 1, max: LIMITS.partners },
      { key: "destination", kind: "text", label: "Where referral links go", help: "Usually your website's home or booking page.", required: true },
      { key: "angle", kind: "longtext", label: "What the intro email should say", guessed: guessed.includes("angle") },
      MAILBOX_INPUT,
    ];
  },
  steps: (p) => [
    { id: "find", action: "leads.find", params: { kinds: p.partnerKinds, places: p.places, perSearch: p.perSearch, max: 60 } },
    { id: "confirm", action: "partners.confirm", params: { from: "find", max: p.maxPartners } },
    { id: "create", action: "partners.create", params: { from: "confirm", destination: p.destination, prefix: p.prefix } },
    { id: "enrich", action: "leads.enrich", params: { from: "create", top: p.maxPartners } },
    { id: "draft", action: "outreach.draft", params: { kind: "partner_intro", from: "create", max: p.maxPartners, angle: p.angle, batchName: "Partner intros" } },
  ],
});

export const partnerRecipes = [partnerReferrals];
