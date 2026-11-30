// Experiment actions: a second version of a landing page with a stronger
// offer, the experiment that compares the two, and the approvals to publish
// the new page and start the test.
//
// What climbOS can't do yet, said plainly in every summary: climbOS landing
// pages don't split visitors between two pages by themselves (experiments
// keep a hash seed for an on-site script later). The owner sends half their
// visitors to each address and records results in Experiments. On the
// owner's own website, the second version is a fix brief for their web
// person. This recipe reads no results, so the 1,000-row results cap
// (docs/code-audit.md P0 #2) doesn't apply to it.

import { z } from "zod";
import { DRAFT_CREDITS, SECONDS } from "../limits";
import { cleanText, isUuid, line, oneOf, url } from "../schemas";
import type { LandingPageSummary, NewExperiment } from "../content-types";
import type { DraftInput, FixBrief } from "../types";
import { writeOne } from "./content";
import { defineAction, outputOf, plural } from "./define";

// ---------------------------------------------------------------------------
// Puck documents (the blocks in apps/web/src/components/landing/puck-config.tsx)
// ---------------------------------------------------------------------------

type Block = { type: string; props: Record<string, unknown> };
type Doc = { root: { props: Record<string, unknown> }; content: Block[]; zones?: Record<string, unknown> };

const asDoc = (data: unknown): Doc => {
  const d = (data && typeof data === "object" ? structuredClone(data) : {}) as Partial<Doc>;
  return {
    ...d,
    root: d.root && typeof d.root === "object" ? { props: { ...((d.root as { props?: Record<string, unknown> }).props ?? {}) } } : { props: {} },
    content: Array.isArray(d.content) ? (d.content as Block[]).filter((b) => b && typeof b === "object" && typeof b.type === "string") : [],
  };
};

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The offer as a page states it now: its first Hero's subheadline and button, or null. */
export function currentOffer(data: unknown): string | null {
  const hero = asDoc(data).content.find((b) => b.type === "Hero");
  if (!hero) return null;
  const parts = [str(hero.props.subheadline), str(hero.props.primaryLabel)].filter(Boolean);
  return parts.length ? cleanText(parts.join(" · "), 300) : null;
}

/** The page with only the offer changed: the first Hero's headline and subheadline (a Hero is added at the top when there's none). */
export function withOffer(data: unknown, offer: { headline: string; subheadline: string }): Doc {
  const doc = asDoc(data);
  const i = doc.content.findIndex((b) => b.type === "Hero");
  if (i >= 0) {
    const hero = doc.content[i]!;
    doc.content[i] = { ...hero, props: { ...hero.props, headline: offer.headline, subheadline: offer.subheadline } };
  } else {
    const form = doc.content.find((b) => b.type === "LeadForm");
    const anchor = form ? str(form.props.anchor) : "";
    doc.content.unshift({
      type: "Hero",
      props: { id: "Hero-offer", tone: "light", eyebrow: "", headline: offer.headline, subheadline: offer.subheadline, primaryLabel: anchor ? "Get in touch" : "", primaryHref: anchor ? `#${anchor}` : "", secondaryLabel: "", secondaryHref: "", imageUrl: "", imageAlt: "", align: "left" },
    });
  }
  return doc;
}

const CONSENT = "I agree to {business} contacting me about my enquiry. I can ask them to stop at any time.";

/** A simple page from the business profile: a Hero with the current offer and an enquiry form. */
export function pageFromProfile(sender: DraftInput["sender"], offer: { headline: string; subheadline: string }): Doc {
  return {
    root: { props: { title: sender.business } },
    content: [
      { type: "Hero", props: { id: "Hero-1", tone: "light", eyebrow: "", headline: offer.headline, subheadline: offer.subheadline, primaryLabel: "Get in touch", primaryHref: "#contact", secondaryLabel: "", secondaryHref: "", imageUrl: "", imageAlt: "", align: "left" } },
      {
        type: "LeadForm",
        props: { id: "LeadForm-1", tone: "muted", anchor: "contact", heading: "Get in touch", intro: "Tell us what you need and we'll get back to you.", showName: true, showPhone: true, showMessage: true, buttonLabel: "Send", consentText: CONSENT, successMessage: "Thanks, we've got your message and will reply soon." },
      },
    ],
  };
}

const slugOf = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/g, "") || "offer";

// ---------------------------------------------------------------------------
// Sample size (the same formula as planProportion in @climbos/experiments)
// ---------------------------------------------------------------------------

const Z_ALPHA = 1.959964; // two-sided 5%
const Z_BETA = 0.841621; // 80% power

/** Visitors per version to detect a relative lift `mde` on a conversion rate `p1`, or null when it can't be planned. */
export function perVersion(p1: number, mde = 0.2): number | null {
  const p2 = p1 * (1 + mde);
  if (!(p1 > 0 && p1 < 1 && p2 < 1)) return null;
  const pbar = (p1 + p2) / 2;
  return Math.ceil((Z_ALPHA * Math.sqrt(2 * pbar * (1 - pbar)) + Z_BETA * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) ** 2 / (p2 - p1) ** 2);
}

/** The experiment's plan from a page's last 30 days. */
export function experimentPlan(page: Pick<LandingPageSummary, "views" | "responses"> | null): Pick<NewExperiment, "baselineValue" | "mde" | "dailyUnits" | "plannedUnitsPerVariation" | "plannedDays" | "decisionRule"> {
  const views = page?.views ?? 0;
  const rate = views >= 30 && page!.responses > 0 ? page!.responses / views : null;
  const n = rate ? perVersion(rate) : null;
  const daily = views >= 30 ? Math.max(1, Math.round(views / 30)) : null;
  const days = n && daily ? Math.max(7, Math.ceil((n * 2) / daily)) : null;
  return {
    baselineValue: rate ? Math.round(rate * 10_000) / 100 : null,
    mde: n ? 0.2 : null,
    dailyUnits: daily,
    plannedUnitsPerVariation: n,
    plannedDays: days,
    decisionRule: n
      ? `Run until each version has ${n.toLocaleString("en-US")} visitors${days ? ` (about ${days} days)` : ""} and at least 7 days. Keep the stronger offer only if its 95% interval is entirely above the current page; otherwise keep the current page.`
      : "Run for at least 14 days and until each version has a few hundred visitors. Keep the stronger offer only if climbOS's interval rules out no change; otherwise keep the current page.",
  };
}

// ---------------------------------------------------------------------------
// The pages
// ---------------------------------------------------------------------------

export type OfferPagesOutput = {
  control: { id: string; slug: string; title: string; created: boolean } | null;
  variant: { id: string; slug: string; title: string } | null;
  headline: string;
  subheadline: string;
  website: string | null;
  prefix: string;
};

async function offerCopy(ctx: Parameters<typeof writeOne>[0], offer: string, link: string | null) {
  const sender = await ctx.services.sender();
  const state = { noCredits: false, ai: 0 };
  const copy = await writeOne(ctx, { kind: "offer_headline", sender, topic: offer, link, maxLength: 200 }, state);
  return { sender, headline: cleanText(copy.title, 100) || cleanText(offer, 100), subheadline: cleanText(copy.body, 200) || cleanText(offer, 200), ai: state.ai > 0 };
}

export const offerPages = defineAction({
  key: "experiments.offer_pages",
  title: "Make a second version of a landing page that leads with a stronger offer (drafts)",
  params: z.object({ pageId: z.unknown().optional().transform((v) => (isUuid(v) ? v.toLowerCase() : null)), offer: line(200), current: line(300) }),
  estimate: (p) => ({
    credits: DRAFT_CREDITS,
    aiCredits: DRAFT_CREDITS,
    seconds: SECONDS.draftEach + SECONDS.write * 2,
    text: p.pageId ? `Copy your page and lead with “${p.offer || "the new offer"}”, changing nothing else (a draft)` : `Make a landing page from your profile, plus a second version that leads with “${p.offer || "the new offer"}” (drafts)`,
  }),
  async run(p, ctx) {
    if (!p.offer) throw new Error("Write the offer to test first.");
    const prefix = await ctx.services.experiments.pagePrefix();
    const { sender, headline, subheadline, ai } = await offerCopy(ctx, p.offer, null);
    let control: OfferPagesOutput["control"] = null;
    let base: unknown;
    let theme = "#2f3c29";
    let seo: { title: string | null; description: string | null } = { title: null, description: null };
    if (p.pageId) {
      const page = await ctx.services.experiments.page(p.pageId);
      if (!page) throw new Error("That landing page isn't there any more. Plan this again.");
      control = { id: page.id, slug: page.slug, title: page.title, created: false };
      base = page.data;
      theme = page.themeColor;
      seo = { title: page.seoTitle, description: page.seoDescription };
    } else {
      const now = { headline: cleanText(`${sender.business}${sender.offerings ? `: ${sender.offerings}` : ""}`, 100), subheadline: cleanText(p.current || (sender.customers ? `For ${sender.customers}. Get in touch and we'll reply within a working day.` : "Get in touch and we'll reply within a working day."), 200) };
      base = pageFromProfile(sender, now);
      const made = await ctx.services.experiments.createPage({ slug: slugOf(sender.business), title: cleanText(sender.business, 100) || "Our offer", data: base, themeColor: theme, seoTitle: cleanText(sender.business, 70) || null, seoDescription: null });
      await ctx.record({ kind: "landing_page", ref: made.id, label: `Landing page: ${sender.business}`.slice(0, 200), link: `pages/${made.id}/edit` });
      control = { id: made.id, slug: made.slug, title: cleanText(sender.business, 100) || "Our offer", created: true };
    }
    const title = `${control.title.slice(0, 100)} (offer test)`;
    const variant = await ctx.services.experiments.createPage({ slug: `${control.slug.slice(0, 50)}-offer`, title, data: withOffer(base, { headline, subheadline }), themeColor: theme, seoTitle: seo.title, seoDescription: seo.description });
    await ctx.record({ kind: "landing_page", ref: variant.id, label: `Landing page: ${title}`.slice(0, 200), link: `pages/${variant.id}/edit` });
    return {
      output: { control, variant: { id: variant.id, slug: variant.slug, title }, headline, subheadline, website: null, prefix } satisfies OfferPagesOutput,
      summary: `Made ${control.created ? "a page from your profile and " : ""}a second version at ${prefix}/${variant.slug} that leads with “${headline}”${ai ? "" : " (written from your offer, no AI)"}. Both are drafts.`,
    };
  },
});

export const ownSiteBrief = defineAction({
  key: "experiments.own_site_brief",
  title: "A fix brief for a second version of the owner's own page with the stronger offer",
  params: z.object({ offer: line(200), current: line(300), website: url() }),
  estimate: (p) => ({ credits: DRAFT_CREDITS, aiCredits: DRAFT_CREDITS, seconds: SECONDS.draftEach, text: `Write a brief for your web person: a second version of your page that leads with “${p.offer || "the new offer"}”` }),
  async run(p, ctx) {
    if (!p.offer) throw new Error("Write the offer to test first.");
    const { headline, subheadline } = await offerCopy(ctx, p.offer, null);
    const site = p.website ?? "your website";
    const brief: FixBrief = {
      kind: "fix",
      title: "A second version of your page with the new offer",
      summary: "climbOS can't edit your own website or split its visitors, so your web person makes the second version and you record results in Experiments.",
      items: [
        { what: "Copy the page most visitors land on to a new address", where: `${site}, for example /offer`, why: "The test compares the two pages, so the original stays exactly as it is." },
        { what: "On the copy, change only the main headline and the line under it", where: "The top of the new page", why: "Changing only the offer shows what made the difference.", snippet: `${headline}\n${subheadline}` },
        { what: "Send half your visitors to each page", where: "Alternate the links in your ads, emails or posts week by week, or use your site's own A/B tool", why: "Both versions need a fair share of similar visitors." },
        { what: "Count visitors and enquiries for each page every week", where: "Experiments in climbOS: Record results", why: "climbOS works out which offer wins once both have enough visitors." },
      ],
    };
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: brief.title });
    return { output: { control: null, variant: null, headline, subheadline, website: p.website, prefix: "" } satisfies OfferPagesOutput, summary: "Wrote the brief for the second version of your page.", briefs: [brief] };
  },
});

// ---------------------------------------------------------------------------
// The experiment and its approvals
// ---------------------------------------------------------------------------

export const createExperiment = defineAction({
  key: "experiments.create",
  title: "Record the offer test in Experiments, planned from the page's own numbers",
  params: z.object({ from: line(40, "pages"), offer: line(200), current: line(300), mode: oneOf(["climbos", "own_site"] as const, "climbos") }),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write, text: "Set up the experiment: half your visitors on each version, decided by enquiries" }),
  async run(p, ctx) {
    const pages = outputOf<OfferPagesOutput>(ctx, p.from);
    const stats = pages.control ? ((await ctx.services.experiments.pages()).find((x) => x.id === pages.control!.id) ?? null) : null;
    const plan = experimentPlan(stats);
    const controlName = pages.control ? `Current page (${pages.prefix}/${pages.control.slug})` : "Your current page";
    const variantName = pages.variant ? `Stronger offer (${pages.prefix}/${pages.variant.slug})` : "Page with the new offer";
    const input: NewExperiment = {
      name: cleanText(`Offer test: ${p.offer}`, 200),
      hypothesis: cleanText(`Leading with “${p.offer}”${p.current ? ` instead of “${p.current}”` : ""} will get more visitors to enquire, because the offer is the main reason people say yes or no.`, 2000),
      metricName: "enquiries",
      unitName: "visitors",
      variations: [
        { key: "control", name: controlName.slice(0, 120), weight: 0.5 },
        { key: "offer", name: variantName.slice(0, 120), weight: 0.5 },
      ],
      ...plan,
    };
    const { id } = await ctx.services.experiments.createExperiment(input);
    await ctx.record({ kind: "experiment", ref: id, label: input.name, link: `experiments/${id}` });
    return {
      output: { experimentId: id },
      summary: plan.plannedUnitsPerVariation
        ? `Set up the experiment: ${plan.plannedUnitsPerVariation.toLocaleString("en-US")} visitors per version${plan.plannedDays ? `, about ${plan.plannedDays} days at your current traffic` : ""}.`
        : `Set up the experiment.${stats ? ` The page had ${plural(stats.views, "view", "views")} in 30 days, too few to plan a length, so run it at least 14 days.` : ""}`,
    };
  },
});

export const requestStart = defineAction({
  key: "experiments.request_start",
  title: "Ask for approval to publish the new page and start the experiment",
  params: z.object({ pages: line(40, "pages"), experiment: line(40, "experiment") }),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write, approval: true, text: "Send the new page and the experiment to Approvals: nothing goes live until you approve" }),
  async run(p, ctx) {
    const pages = outputOf<OfferPagesOutput>(ctx, p.pages);
    const { experimentId } = outputOf<{ experimentId: string }>(ctx, p.experiment);
    const toPublish = [pages.control?.created ? pages.control : null, pages.variant].filter((x): x is { id: string; slug: string; title: string } => !!x);
    for (const page of toPublish) await ctx.services.experiments.requestPagePublish(page.id);
    await ctx.services.experiments.requestStart(experimentId);
    const split = pages.variant
      ? `climbOS pages don't split visitors by themselves yet: once both are live, send half your visitors to ${pages.prefix}/${pages.control!.slug} and half to ${pages.prefix}/${pages.variant.slug} (alternate the links in your ads, emails or posts), and record results in Experiments.`
      : "Record each version's visitors and enquiries in Experiments every week.";
    return {
      output: { pages: toPublish.length, experimentId },
      summary: `${toPublish.length ? `${plural(toPublish.length, "page", "pages")} and the experiment wait` : "The experiment waits"} in Approvals. ${split}`,
    };
  },
});

export const experimentActions = [offerPages, ownSiteBrief, createExperiment, requestStart];
