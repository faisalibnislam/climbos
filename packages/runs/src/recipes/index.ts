// The recipe registry: playbook key -> recipe. Adding a playbook means adding
// its recipe (and any new actions) in its module's file and ONE line here.
// Playbooks without a recipe get the guided checklist (./fallback.ts).

import { PLAYBOOKS } from "@climbos/plan/advisor";
import type { Recipe } from "../types";
import { checklistRecipe } from "./fallback";
import { leadsRecipes } from "./leads";
import { partnerRecipes } from "./partners";
import { journeyRecipes } from "./journeys";
import { pageRecipes } from "./pages";
import { moneyRecipes } from "./money";
import { siteRecipes } from "./site";
import { measureRecipes } from "./measure";
import { contentRecipes } from "./content";
import { insightsRecipes } from "./insights";
import { adsRecipes } from "./ads";
import { experimentRecipes } from "./experiments";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRecipe = Recipe<any>;

const REGISTERED: readonly AnyRecipe[] = [
  ...leadsRecipes,
  ...partnerRecipes,
  ...journeyRecipes,
  ...pageRecipes,
  ...moneyRecipes,
  ...siteRecipes,
  ...measureRecipes,
  ...contentRecipes,
  ...insightsRecipes,
  ...adsRecipes,
  ...experimentRecipes,
  // journeys, calendar/content, ads, pages, experiments, insights, measure, money and plan recipes go here.
];

export const RECIPES: ReadonlyMap<string, AnyRecipe> = (() => {
  const m = new Map<string, AnyRecipe>();
  const known = new Set(PLAYBOOKS.map((p) => p.key));
  for (const r of REGISTERED) {
    if (m.has(r.key)) throw new Error(`Two recipes for ${r.key}.`);
    if (!known.has(r.key)) throw new Error(`Recipe ${r.key} has no playbook.`);
    m.set(r.key, r);
  }
  return m;
})();

/** The recipe for a playbook (its own, or the checklist), or null for an unknown key. */
export function recipeFor(playbookKey: string | null | undefined): AnyRecipe | null {
  if (!playbookKey) return null;
  const own = RECIPES.get(playbookKey);
  if (own) return own;
  const playbook = PLAYBOOKS.find((p) => p.key === playbookKey);
  return playbook ? checklistRecipe(playbook) : null;
}

/** True when the playbook has a full recipe (not only the checklist). */
export const hasRecipe = (playbookKey: string | null | undefined) => !!playbookKey && RECIPES.has(playbookKey);
