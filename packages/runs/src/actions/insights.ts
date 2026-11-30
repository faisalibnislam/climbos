// Customer insights actions: read what customers say (the existing sentiment
// and theme analysis, no external AI), turn complaints into a short report
// with fixes, pick happy customers' stories to share (with their
// permission), and draft replies to reviews.
//
// climbOS has no posting API for Google Business Profile, Yelp or any other
// review site, so replies are copy-ready text (and a brief for whoever
// manages the profiles), never posted.

import { z } from "zod";
import { PLAYBOOKS } from "@climbos/plan/advisor";
import { DRAFT_CREDITS, SECONDS } from "../limits";
import { cleanText, count, ids, line, oneOf } from "../schemas";
import type { FeedbackAnalysisResult, FeedbackItem } from "../content-types";
import type { DraftInput, FixBrief } from "../types";
import { CONTENT_LIMITS, WEEKDAYS, WEEKDAY_LABELS, postSlots, slotLabel, writeOne, type PostPlan, type PostPlanOutput } from "./content";
import { defineAction, mapLimit, outputOf, plural } from "./define";

export const INSIGHTS_LIMITS = { replies: 25, themes: 5 } as const;

// ---------------------------------------------------------------------------
// Analysis and the complaints report
// ---------------------------------------------------------------------------

export const analyse = defineAction({
  key: "insights.analyse",
  title: "Group feedback into themes and sentiment (the existing analysis, no external AI)",
  params: z.object({ days: count(7, 365, 90) }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write * 3, text: `Read your feedback from the last ${p.days} days and group it into themes` }),
  async run(p, ctx) {
    ctx.progress("reading feedback", 20);
    const r = await ctx.services.insights.analyse(p.days);
    const complaints = r.themes.filter((t) => t.negative > 0);
    return {
      output: r,
      summary: r.analysed
        ? `Read ${plural(r.analysed, "piece of feedback", "pieces of feedback")}: ${plural(r.negative, "reads", "read")} as a complaint${complaints.length ? `, across ${plural(complaints.length, "theme", "themes")}` : ""}.`
        : "There's no feedback to read yet. Import a CSV in Customer insights, or connect Livoform.",
    };
  },
});

type Fix = { test: RegExp; fix: string; playbook: string | null };

/** What to do about a theme, by its words. Each points at a playbook when one fits. */
const FIXES: Fix[] = [
  { test: /\b(price|prices|pricing|expensive|cost|costs|charge|charged|fee|fees|quote|bill|overpriced)\b/i, fix: "Say what things cost before people ask: a starting price on your site, and no surprises on the bill.", playbook: "show-a-starting-price" },
  { test: /\b(wait|waiting|slow|late|delay|delayed|hours|days|response|respond|reply|replied|call back|callback|answer|ignored)\b/i, fix: "Answer every enquiry within a day, and follow up the ones that didn't book.", playbook: "follow-up-unbooked-enquiries" },
  { test: /\b(book|booking|appointment|appointments|cancel|cancelled|reschedule|slot|slots)\b/i, fix: "Make booking and changing a visit easy, and send reminders so fewer slip.", playbook: "remind-clients-to-rebook" },
  { test: /\b(website|site|online|link|page|form|phone number|email address|contact)\b/i, fix: "Check every page's links, phone number and contact form on a phone.", playbook: "fix-broken-links-and-contact-details" },
  { test: /\b(delivery|deliver|delivered|shipping|arrived|arrive|parcel|package|order|orders)\b/i, fix: "Tell customers when to expect their order, and check where deliveries go wrong.", playbook: null },
  { test: /\b(rude|staff|attitude|unfriendly|unhelpful|manner|manager|service)\b/i, fix: "Agree how the team greets and answers customers, and write it down so new staff follow it.", playbook: null },
  { test: /\b(quality|broke|broken|faulty|wrong|mistake|damaged|dirty|cold)\b/i, fix: "Find the step where it goes wrong and add a check before it reaches the customer.", playbook: null },
];

const MODULE_PATH: Record<string, string> = { pages: "pages", journeys: "journeys", insights: "insights", plan: "plan", calendar: "calendar", ads: "ads", experiments: "experiments", leads: "leads", partners: "partners", money: "money", measure: "measure" };

/** The suggested fix for a theme: a sentence, and the playbook (title and where it's done) when one fits. */
export function fixFor(label: string, quotes: readonly string[]): { fix: string; playbook: { key: string; title: string; href: string } | null } {
  const text = `${label} ${quotes.join(" ")}`;
  const f = FIXES.find((x) => x.test.test(label)) ?? FIXES.find((x) => x.test.test(text));
  const pb = f?.playbook ? PLAYBOOKS.find((p) => p.key === f.playbook) : undefined;
  return {
    fix: f?.fix ?? "Read the full comments, find the cause they share, and fix that one thing first.",
    playbook: pb ? { key: pb.key, title: pb.title, href: MODULE_PATH[pb.module] ?? "plan" } : null,
  };
}

export const complaintsReport = defineAction({
  key: "insights.complaints_report",
  title: "A short complaints report: top themes, example quotes and a fix for each",
  params: z.object({ from: line(40, "analyse"), top: count(1, INSIGHTS_LIMITS.themes, 3) }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write, text: `Write a short report on the top ${plural(p.top, "complaint", "complaints")}, with a fix for each` }),
  async run(p, ctx) {
    const r = outputOf<FeedbackAnalysisResult>(ctx, p.from);
    const top = r.themes.filter((t) => t.negative > 0).sort((a, b) => b.negative - a.negative || b.count - a.count).slice(0, p.top);
    if (!top.length) {
      return { output: { themes: 0 }, summary: r.analysed ? "No complaint comes up more than once, so there's no theme to fix first. Check again when more feedback is in." : "No feedback to report on yet." };
    }
    const reply = PLAYBOOKS.find((x) => x.key === "reply-to-every-review");
    const brief: FixBrief = {
      kind: "report",
      title: `Your top ${plural(top.length, "complaint", "complaints")}`,
      summary: `From ${plural(r.analysed, "piece of feedback", "pieces of feedback")}, ${plural(r.negative, "complaint", "complaints")} in all. Fix the first one before changing anything else.`,
      items: [
        ...top.map((t) => {
          const quotes = t.quotes.slice(0, 2).map((q) => q.text);
          const { fix, playbook } = fixFor(t.label, quotes);
          return {
            what: `“${t.label}”: ${plural(t.negative, "complaint", "complaints")} (${Math.round(t.share * 100)}% of feedback mentions it)`,
            where: quotes.length ? quotes.map((q) => `“${q}”`).join(" ") : "No short quote to show.",
            why: playbook ? `${fix} Playbook: ${playbook.title}.` : fix,
            ...(playbook ? { href: playbook.href } : {}),
          };
        }),
        ...(reply ? [{ what: "Answer the people who complained", where: "Customer insights", why: `A calm public reply shows future customers you put things right. Playbook: ${reply.title}.`, href: "insights" }] : []),
      ],
    };
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: brief.title });
    return { output: { themes: top.length }, summary: `The most common complaint is “${top[0]!.label}” (${plural(top[0]!.negative, "complaint", "complaints")}). The report below has a fix for each.`, briefs: [brief] };
  },
});

// ---------------------------------------------------------------------------
// Customer stories
// ---------------------------------------------------------------------------

export const NAMINGS = ["first_name", "initials", "anonymous"] as const;
export type Naming = (typeof NAMINGS)[number];

/** How a customer is named on a post: their first name, their initials, or "A happy customer". */
export function nameFor(author: string | null, naming: Naming): string {
  const parts = cleanText(author, 120).split(/\s+/).filter((w) => /^[\p{L}][\p{L}'-]*$/u.test(w));
  if (!parts.length || naming === "anonymous") return "A happy customer";
  if (naming === "initials") return parts.slice(0, 2).map((w) => `${w[0]!.toUpperCase()}.`).join(" ");
  const first = parts[0]!;
  return first[0]!.toUpperCase() + first.slice(1);
}

export type StoriesOutput = PostPlanOutput & { stories: { feedbackId: string; text: string; name: string; rating: number | null }[] };

export const pickStories = defineAction({
  key: "insights.stories",
  title: "Take the customer stories the owner picked (with permission to quote) and plan a post for each",
  params: z.object({
    ids: ids(CONTENT_LIMITS.stories),
    naming: oneOf(NAMINGS, "first_name"),
    permission: oneOf(["yes", "no"] as const, "no"),
    weekday: oneOf(WEEKDAYS, "thu"),
    hour: count(6, 21, 11),
  }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write, text: p.ids.length ? `Plan ${plural(p.ids.length, "story post", "story posts")}, ${WEEKDAY_LABELS[p.weekday]}s at ${String(p.hour).padStart(2, "0")}:00` : "No stories picked" }),
  async run(p, ctx) {
    // The run screen asks for this before Start; checked again here so stored params can't skip it.
    if (p.permission !== "yes") throw new Error("Confirm you have permission to quote these customers first.");
    if (!p.ids.length) return { output: { items: [], timeZone: null, stories: [] } satisfies StoriesOutput, summary: "No stories picked." };
    const rows = await ctx.services.insights.feedback({ kind: "all", limit: p.ids.length, ids: p.ids });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const picked = p.ids.map((id) => byId.get(id)).filter((r): r is FeedbackItem => !!r && !!r.text.trim());
    const tz = await ctx.services.content.timeZone();
    const now = ctx.now();
    const taken = await ctx.services.content.taken(now.toISOString(), new Date(now.getTime() + 120 * 86_400_000).toISOString());
    const slots = postSlots({ count: picked.length, weeks: picked.length, weekday: p.weekday, hour: p.hour, from: now, now, tz, taken });
    const stories = picked.map((r) => ({ feedbackId: r.id, text: r.text.trim(), name: nameFor(r.author, p.naming), rating: r.rating }));
    const items: PostPlan[] = stories.map((s, i) => ({ at: slots[i]!, kind: "social", topic: `A customer's story about working with us`, quote: { feedbackId: s.feedbackId, text: s.text, author: null, rating: s.rating, name: s.name } }));
    const missing = p.ids.length - picked.length;
    return {
      output: { items, timeZone: tz, stories } satisfies StoriesOutput,
      summary: `Planned ${plural(items.length, "story post", "story posts")}, one a week from ${items[0] ? slotLabel(items[0].at, tz) : "next week"}.${missing ? ` ${plural(missing, "story is", "stories are")} no longer in Customer insights and ${missing === 1 ? "was" : "were"} left out.` : ""}`,
    };
  },
});

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const testimonials = defineAction({
  key: "insights.testimonials",
  title: "Testimonial snippets for a site, in the customers' own words",
  params: z.object({ from: line(40, "stories") }),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write, text: "Make a testimonial snippet of each story for your website" }),
  async run(p, ctx) {
    const { stories } = outputOf<StoriesOutput>(ctx, p.from);
    if (!stories.length) return { output: { snippets: 0 }, summary: "No stories for testimonials." };
    const brief: FixBrief = {
      kind: "copy",
      title: "Testimonials for your website",
      summary: "Each one is the customer's own words, named the way you chose. Put them next to your booking button or price.",
      items: stories.map((s) => ({
        what: `Testimonial from ${s.name}`,
        where: "Next to the booking button or price: a climbOS landing page (Testimonial block) or your own site",
        why: `“${s.text}”`,
        snippet: `<blockquote class="testimonial">\n  <p>“${escapeHtml(s.text)}”</p>\n  <footer>${escapeHtml(s.name)}</footer>\n</blockquote>`,
        language: "html",
        href: "pages",
      })),
    };
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: brief.title });
    return { output: { snippets: stories.length }, summary: `Made ${plural(stories.length, "testimonial snippet", "testimonial snippets")} to copy onto your site.`, briefs: [brief] };
  },
});

// ---------------------------------------------------------------------------
// Review replies (copy-ready: climbOS can't post to review sites)
// ---------------------------------------------------------------------------

export const NO_REVIEW_API = "climbOS can't post replies on Google, Yelp or other review sites: none of them has a connection in climbOS, so nothing here is posted.";

const reviewWhen = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
};

export const replyDrafts = defineAction({
  key: "insights.reply_drafts",
  title: "Draft a reply to each review, ready to copy (climbOS can't post to review sites)",
  params: z.object({
    /** The reviews the owner picked; none means every review in the window. */
    ids: ids(INSIGHTS_LIMITS.replies),
    days: count(1, 365, 90),
    max: count(1, INSIGHTS_LIMITS.replies, 10),
    signoff: line(80),
  }),
  estimate: (p) => {
    const n = p.ids.length ? Math.min(p.ids.length, p.max) : p.max;
    return {
      credits: n * DRAFT_CREDITS,
      aiCredits: n * DRAFT_CREDITS,
      seconds: Math.ceil(n / SECONDS.draftParallel) * SECONDS.draftEach,
      text: `Write ${plural(n, "reply", "replies")} to copy and post yourself (climbOS can't post to review sites)`,
      counts: { replies: n },
    };
  },
  async run(p, ctx) {
    const reviews = (await ctx.services.insights.feedback({ kind: "reviews", limit: p.max, days: p.days, ...(p.ids.length ? { ids: p.ids } : {}) })).slice(0, p.max);
    if (!reviews.length) return { output: { replies: 0, ai: 0, templates: 0 }, summary: `No reviews from the last ${p.days} days in Customer insights. Import them as a CSV first.` };
    const sender: DraftInput["sender"] = await ctx.services.sender();
    const state = { noCredits: false, ai: 0 };
    let done = 0;
    const replies = await mapLimit(reviews, SECONDS.draftParallel, async (r) => {
      const copy = await writeOne(ctx, { kind: "review_reply", sender, topic: `A ${r.rating ? `${r.rating}-star ` : ""}review`, quote: { text: r.text.slice(0, 1500), author: r.author, rating: r.rating }, link: null, maxLength: 600 }, state);
      done++;
      ctx.progress(`${done} of ${reviews.length} written`, (done / reviews.length) * 95);
      return { r, body: p.signoff ? `${copy.body.trim()}\n\n${p.signoff}` : copy.body.trim() };
    });
    const brief: FixBrief = {
      kind: "copy",
      title: `Replies to ${plural(replies.length, "review", "reviews")}`,
      summary: `${NO_REVIEW_API} Copy each reply onto the review, or email this list to whoever manages your profiles.`,
      items: replies.map(({ r, body }) => ({
        what: `Reply to ${cleanText(r.author, 60) || "a customer"}${r.rating ? ` (${r.rating} ${Number(r.rating) === 1 ? "star" : "stars"})` : ""}${reviewWhen(r.createdAt) ? `, ${reviewWhen(r.createdAt)}` : ""}`,
        where: "Where the review was posted (Google, Yelp, Facebook…)",
        why: `They wrote: “${cleanText(r.text, 280)}${r.text.length > 280 ? "…" : ""}”`,
        snippet: body,
      })),
    };
    await ctx.record({ kind: "fix_brief", ref: ctx.run.id, label: brief.title });
    const templates = replies.length - state.ai;
    return {
      output: { replies: replies.length, ai: state.ai, templates },
      summary: `Wrote ${plural(replies.length, "reply", "replies")} to copy. Nothing was posted: climbOS has no way to post to review sites.${templates ? ` ${templates} ${templates === 1 ? "was" : "were"} written from a template${state.noCredits ? " (the reserved credits ran out)" : ""}.` : ""}`,
      briefs: [brief],
    };
  },
});

export const insightsActions = [analyse, complaintsReport, pickStories, testimonials, replyDrafts];
