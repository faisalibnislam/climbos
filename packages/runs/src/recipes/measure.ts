// Recipe for the Measure playbook find-pages-losing-search-clicks: the last
// 28 days of Search Console against the 28 before, page by page, why each
// losing page lost clicks, a report and a fix brief. Needs Search Console.

import { z } from "zod";
import { count } from "../schemas";
import { defineRecipe } from "./define";
import { SEARCH_CONSOLE } from "./site";

const KEY = "find-pages-losing-search-clicks";

const losingParams = z.object({
  minClicks: count(1, 1000, 5),
  maxPages: count(1, 25, 10),
});
export type LosingParams = z.output<typeof losingParams>;

export const findPagesLosingClicks = defineRecipe<LosingParams>({
  key: KEY,
  title: "Find the pages that are losing search clicks",
  params: losingParams,
  defaults: async () => losingParams.parse({}),
  inputs(_p, facts) {
    return [
      {
        ...SEARCH_CONSOLE,
        required: true,
        help: facts.connections.search_console === "connected"
          ? "Connected. climbOS reads clicks, impressions and position for every page."
          : "This needs Search Console: it's the only place Google shares clicks per page. Connect it in one click (read-only), then pick your site in Measure if you have more than one.",
      },
      { key: "minClicks", kind: "number", label: "Only pages that had at least", min: 1, max: 1000, unit: "clicks before" },
      { key: "maxPages", kind: "number", label: "Pages to look into, at most", min: 1, max: 25 },
    ];
  },
  steps: (p) => [
    { id: "compare", action: "measure.compare_pages", params: { minClicks: p.minClicks, maxPages: p.maxPages, playbook: KEY } },
    { id: "brief", action: "measure.losing_brief", params: { from: "compare" } },
  ],
  repeatable: true,
  weekly: (p) => p,
  weeklyNote: "Every week, a fresh look at which pages lost clicks in Google.",
});

export const measureRecipes = [findPagesLosingClicks];
