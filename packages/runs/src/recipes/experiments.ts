// Recipe for test-stronger-offer: a second version of the most visited
// climbOS landing page that leads with a stronger offer (or, without one, a
// page made from the business profile, or a brief for the owner's own site),
// an experiment planned from the page's own numbers, and both waiting in
// Approvals.

import { z } from "zod";
import { cleanText, isUuid, line, oneOf, url } from "../schemas";
import type { LandingPageSummary } from "../content-types";
import type { InputSpec, PlanFacts } from "../types";
import { aiText, applyStrings, defineRecipe } from "./define";

const pageRows = z.unknown().optional().transform((v): LandingPageSummary[] =>
  (Array.isArray(v) ? v : [])
    .map((r) => (r ?? {}) as Record<string, unknown>)
    .filter((r) => isUuid(r.id))
    .slice(0, 12)
    .map((r) => ({
      id: String(r.id).toLowerCase(),
      slug: cleanText(r.slug, 60),
      title: cleanText(r.title, 120) || "Landing page",
      status: r.status === "published" ? "published" : "draft",
      views: Math.max(0, Math.floor(Number(r.views) || 0)),
      responses: Math.max(0, Math.floor(Number(r.responses) || 0)),
      offer: cleanText(r.offer, 300) || null,
    })),
);

const offerParams = z.object({
  pages: pageRows,
  pageId: z.unknown().optional().transform((v) => (isUuid(v) ? v.toLowerCase() : "")),
  /** No climbOS page: make one from the profile, or test on the owner's own site. */
  mode: oneOf(["climbos", "own_site"] as const, "climbos"),
  offer: line(200),
  current: line(300),
  website: url(),
});
export type OfferParams = z.output<typeof offerParams>;

/** A starting suggestion by business model; the owner confirms or rewrites it. */
export function offerFor(facts: PlanFacts): string {
  switch (facts.profile.businessModel) {
    case "saas":
      return "Try it free for 14 days, no card needed";
    case "ecommerce":
      return "Free delivery on your first order";
    case "local_services":
      return "A free first consultation, with no obligation";
    default:
      return "A free 20-minute call to plan your first step";
  }
}

const pageOf = (p: OfferParams) => p.pages.find((x) => x.id === p.pageId) ?? null;

export const testStrongerOffer = defineRecipe<OfferParams>({
  key: "test-stronger-offer",
  title: "Test a stronger offer on your landing page",
  params: offerParams,
  async defaults({ facts, data }) {
    const pages = data.experiments ? await data.experiments.pages() : [];
    const top = [...pages].sort((a, b) => Number(b.status === "published") - Number(a.status === "published") || b.views - a.views)[0];
    return offerParams.parse({ pages, pageId: top?.id ?? "", offer: offerFor(facts), current: top?.offer ?? "", website: facts.profile.website });
  },
  async refresh(p) {
    // A different page picked: its current offer is what the test compares against.
    const page = pageOf(p);
    return page && page.offer && !p.current ? { ...p, current: page.offer } : p;
  },
  planner: {
    schema: z.object({
      offer: aiText("One stronger offer to test on this business's main landing page, under 120 characters: a free consultation, a trial, a first-visit extra or similar that fits what it sells. No prices, percentages or numbers unless they're in the data."),
    }),
    instructions: "Suggest one stronger offer this business could test on its landing page.",
    apply: (answer, defaults) => applyStrings(answer, defaults, ["offer"]),
  },
  inputs(p, _facts, guessed) {
    const specs: InputSpec[] = [];
    if (p.pages.length) {
      specs.push({
        key: "pageId",
        kind: "choice",
        label: "Page to test",
        options: p.pages.map((x) => ({ value: x.id, label: x.title, detail: `${x.status === "published" ? "Live" : "Draft"} · ${x.views.toLocaleString("en-US")} views and ${x.responses.toLocaleString("en-US")} enquiries in 30 days` })),
        required: true,
      });
    } else {
      specs.push({
        key: "mode",
        kind: "choice",
        label: "You have no climbOS landing page yet",
        options: [
          { value: "climbos", label: "Make one from my business profile", detail: "Plus the second version with the new offer, both waiting for your approval" },
          { value: "own_site", label: "Test it on my own website", detail: "climbOS writes a brief for your web person; you record results in Experiments" },
        ],
      });
    }
    specs.push(
      { key: "offer", kind: "text", label: "The stronger offer to test", help: "Only the offer changes, so you can tell what made the difference.", required: true, guessed: guessed.includes("offer") || !guessed.length },
      { key: "current", kind: "text", label: "The offer you make now", help: p.pages.length ? "As the page states it. Change it if that's not quite it." : "In a few words, for the experiment's record." },
    );
    return specs;
  },
  steps: (p) => {
    const ownSite = !p.pages.length && p.mode === "own_site";
    const pageId = pageOf(p)?.id ?? null;
    return [
      ownSite
        ? { id: "pages", action: "experiments.own_site_brief", params: { offer: p.offer, current: p.current, website: p.website } }
        : { id: "pages", action: "experiments.offer_pages", params: { pageId, offer: p.offer, current: p.current } },
      { id: "experiment", action: "experiments.create", params: { from: "pages", offer: p.offer, current: p.current, mode: ownSite ? "own_site" : "climbos" } },
      { id: "approve", action: "experiments.request_start", params: { pages: "pages", experiment: "experiment" } },
    ];
  },
});

export const experimentRecipes = [testStrongerOffer];
