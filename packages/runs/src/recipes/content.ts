// Recipes for the content calendar: plan-steady-helpful-content and
// share-customer-stories. Posts are drafted into Content and each one waits
// in Approvals; nothing is posted until it's approved.

import { z } from "zod";
import { CONTENT_LIMITS, WEEKDAYS, WEEKDAY_LABELS } from "../actions/content";
import { NAMINGS } from "../actions/insights";
import { NETWORK_LABELS, SOCIAL_NETWORKS, type FeedbackItem, type SocialNetwork } from "../content-types";
import { cleanText, count, day, flag, ids, isUuid, oneOf, phrases, url } from "../schemas";
import type { ConnectionProvider, InputSpec, PlanFacts } from "../types";
import { aiPhrases, applyStrings, defineRecipe, optionsOf, splitPhrases } from "./define";

// ---------------------------------------------------------------------------
// Shared by the content and insights recipes
// ---------------------------------------------------------------------------

/** Networks climbOS writes for. Instagram needs an image on every post, which a run can't add, so it's left out. */
export const POST_NETWORKS: readonly SocialNetwork[] = SOCIAL_NETWORKS.filter((n) => n !== "instagram");

export const connectedNetworks = (facts: PlanFacts): SocialNetwork[] => POST_NETWORKS.filter((n) => facts.connections[`social_${n}` as ConnectionProvider] === "connected");

export const SOCIAL_INPUT: InputSpec = {
  key: "social",
  kind: "connection",
  label: "Connect a social account",
  help: "Posts go to your own accounts, only after you approve each one.",
  providers: POST_NETWORKS.map((n) => `social_${n}` as ConnectionProvider),
  required: true,
};

/** Shown when Customer insights is empty: import a CSV there, or connect Livoform. */
export const FEEDBACK_INPUT: InputSpec = {
  key: "feedbackSource",
  kind: "connection",
  label: "Add your customers' feedback first",
  help: "Import reviews or survey answers as a CSV in Customer insights, or connect Livoform. Then come back to this plan.",
  providers: ["livoform"],
  required: true,
};

export const noFeedback = (facts: PlanFacts) => facts.counts.feedback === 0;

const channelList = z.unknown().optional().transform((v) => [...new Set((Array.isArray(v) ? v : typeof v === "string" ? [v] : []).filter((c): c is SocialNetwork => (POST_NETWORKS as readonly unknown[]).includes(c)))]);

export const channelsInput = (p: { channels: SocialNetwork[] }, facts: PlanFacts): InputSpec => {
  const on = connectedNetworks(facts);
  return {
    key: "channels",
    kind: "multi",
    label: "Post to",
    help: on.length ? "Your connected accounts. Instagram needs an image on every post, so add those in Content yourself." : "Connect an account below first.",
    options: [...new Set([...on, ...p.channels])].map((n) => ({ value: n, label: NETWORK_LABELS[n], ...(on.includes(n) ? {} : { detail: "not connected" }) })),
    required: true,
  };
};

const timeInputs = (): InputSpec[] => [
  { key: "weekday", kind: "choice", label: "Post on", options: WEEKDAYS.map((d) => ({ value: d, label: WEEKDAY_LABELS[d] })) },
  { key: "hour", kind: "number", label: "At (hour, your time zone)", min: 6, max: 21, unit: ":00" },
];

/** Feedback rows kept in a plan for the owner to pick from. */
export const feedbackRows = z.unknown().optional().transform((v): FeedbackItem[] =>
  (Array.isArray(v) ? v : [])
    .map((r) => (r ?? {}) as Record<string, unknown>)
    .filter((r) => isUuid(r.id) && typeof r.text === "string" && r.text.trim())
    .slice(0, 25)
    .map((r) => ({
      id: String(r.id).toLowerCase(),
      source: cleanText(r.source, 20) || "review",
      author: cleanText(r.author, 120) || null,
      rating: typeof r.rating === "number" && r.rating >= 0 && r.rating <= 5 ? r.rating : null,
      text: String(r.text).slice(0, 1000),
      createdAt: typeof r.createdAt === "string" ? r.createdAt.slice(0, 30) : "",
      sentiment: typeof r.sentiment === "number" ? Math.max(-1, Math.min(1, r.sentiment)) : null,
    })),
);

export const feedbackOption = (f: FeedbackItem) => ({
  value: f.id,
  label: `“${cleanText(f.text, 140)}${f.text.length > 140 ? "…" : ""}”`,
  detail: [f.author, f.rating ? `${f.rating} ${f.rating === 1 ? "star" : "stars"}` : null, f.createdAt ? f.createdAt.slice(0, 10) : null].filter(Boolean).join(" · "),
});

// ---------------------------------------------------------------------------
// plan-steady-helpful-content
// ---------------------------------------------------------------------------

const steadyParams = z.object({
  themes: phrases(8, 120),
  posts: count(0, CONTENT_LIMITS.posts, 4),
  blogs: count(0, CONTENT_LIMITS.blogs, 0),
  weeks: count(1, CONTENT_LIMITS.weeks, 4),
  channels: channelList,
  link: url(),
  weekday: oneOf(WEEKDAYS, "tue"),
  hour: count(6, 21, 10),
  startOn: day(),
  useQuestions: flag(true),
  /** Weekly repeats carry on after the posts already planned. */
  continueAfterPlanned: flag(false),
});
export type SteadyParams = z.output<typeof steadyParams>;

/** Themes from what climbOS knows: the offerings, the audit's top fixes and the recommendation's question. */
export function themesFrom(facts: PlanFacts): string[] {
  const out = [
    ...splitPhrases(facts.profile.offerings, 3).map((o) => `How ${o} works and what it costs`),
    ...(facts.profile.customers ? [`Common mistakes ${splitPhrases(facts.profile.customers, 1)[0] ?? "customers"} make, and how to avoid them`] : []),
    ...(facts.recommendation?.question ? [cleanText(facts.recommendation.question, 120)] : []),
  ];
  return [...new Set(out.map((t) => cleanText(t, 120)).filter(Boolean))].slice(0, 5);
}

export const planSteadyHelpfulContent = defineRecipe<SteadyParams>({
  key: "plan-steady-helpful-content",
  title: "Plan a steady rhythm of helpful posts",
  params: steadyParams,
  async defaults({ facts }) {
    const on = connectedNetworks(facts);
    return steadyParams.parse({ themes: themesFrom(facts), posts: 4, weeks: 4, channels: on, link: facts.profile.website });
  },
  planner: {
    schema: z.object({
      themes: aiPhrases(6, "Four to six topics for short, helpful posts this business's customers would search for or ask about. Each a plain phrase or question under 100 characters. Use the customers' questions and the audit when given. No numbers, prices or promises."),
    }),
    instructions: "Suggest topics for a month of short, helpful posts that answer what this business's customers ask.",
    apply: (answer, defaults) => applyStrings(answer, defaults, ["themes"]),
  },
  inputs(p, facts, guessed) {
    const specs: InputSpec[] = [
      {
        key: "themes",
        kind: "multi",
        label: "What to write about",
        help: `climbOS also answers questions your customers asked in Customer insights.${facts.connections.search_console === "connected" ? " Search Console is connected, but climbOS only keeps its totals, not the searches people typed, so it can't pick themes from it." : ""}`,
        options: optionsOf(p.themes, themesFrom(facts)),
        allowAdd: true,
        max: 8,
        required: true,
        guessed: guessed.includes("themes"),
      },
      { key: "posts", kind: "number", label: "Social posts", min: 0, max: CONTENT_LIMITS.posts, help: "A steady rhythm matters more than volume. One a week is a good start." },
      { key: "blogs", kind: "number", label: "Blog drafts for your own site", min: 0, max: CONTENT_LIMITS.blogs, help: "climbOS drafts them; you publish them on your website." },
      { key: "weeks", kind: "number", label: "Over the next", min: 1, max: CONTENT_LIMITS.weeks, unit: "weeks" },
      ...timeInputs(),
      { key: "link", kind: "text", label: "Link each post to", help: "The page where people book or buy." },
    ];
    if (p.posts > 0) specs.splice(1, 0, channelsInput(p, facts));
    if (p.posts > 0 && !connectedNetworks(facts).length) specs.push(SOCIAL_INPUT);
    return specs;
  },
  steps: (p) => [
    { id: "plan", action: "content.plan", params: { themes: p.themes, posts: p.posts, blogs: p.blogs, weeks: p.weeks, weekday: p.weekday, hour: p.hour, startOn: p.startOn, useQuestions: p.useQuestions, continueAfterPlanned: p.continueAfterPlanned } },
    { id: "draft", action: "content.draft", params: { from: "plan", channels: p.channels, link: p.link, max: p.posts + p.blogs } },
    { id: "approve", action: "content.request_publish", params: { from: "draft", expected: p.posts } },
  ],
  repeatable: true,
  weeklyNote: "Every week, one more week of posts after the ones already planned, each sent for your approval.",
  // Each week: one more week of posts after the ones already planned, so the calendar stays a few weeks ahead.
  weekly: (p) => ({ ...p, weeks: 1, posts: Math.ceil(p.posts / p.weeks), blogs: Math.ceil(p.blogs / p.weeks), startOn: null, continueAfterPlanned: true }),
});

// ---------------------------------------------------------------------------
// share-customer-stories
// ---------------------------------------------------------------------------

const storiesParams = z.object({
  candidates: feedbackRows,
  picks: ids(CONTENT_LIMITS.stories),
  /** "yes" once the owner confirms; anything else is empty, so Start waits for it. */
  permission: z.unknown().optional().transform((v): "yes" | "" => (v === "yes" ? "yes" : "")),
  naming: oneOf(NAMINGS, "first_name"),
  channels: channelList,
  link: url(),
  weekday: oneOf(WEEKDAYS, "thu"),
  hour: count(6, 21, 11),
});
export type StoriesParams = z.output<typeof storiesParams>;

const picked = (p: StoriesParams) => p.picks.filter((id) => p.candidates.some((c) => c.id === id));

export const shareCustomerStories = defineRecipe<StoriesParams>({
  key: "share-customer-stories",
  title: "Turn happy customer stories into posts",
  params: storiesParams,
  async defaults({ facts, data }) {
    const positive = data.insights ? await data.insights.feedback({ kind: "positive", limit: 12, days: 365 }) : [];
    // Longer, specific stories first; at most three picked to start.
    const ranked = [...positive].filter((f) => f.text.trim().length >= 40).sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || b.text.length - a.text.length);
    return storiesParams.parse({ candidates: ranked, picks: ranked.slice(0, 3).map((f) => f.id), channels: connectedNetworks(facts), link: facts.profile.website });
  },
  inputs(p, facts) {
    const specs: InputSpec[] = [];
    if (noFeedback(facts)) specs.push(FEEDBACK_INPUT);
    specs.push(
      {
        key: "picks",
        kind: "multi",
        label: p.candidates.length ? "Which stories to share" : "No happy reviews in Customer insights yet",
        help: p.candidates.length ? "Each becomes a post in the customer's own words, plus a testimonial for your site." : "Import your reviews in Customer insights, then plan this again.",
        options: p.candidates.map(feedbackOption),
        max: CONTENT_LIMITS.stories,
        required: true,
      },
      {
        key: "permission",
        kind: "choice",
        label: "Permission to quote",
        help: "Ask each customer first, and how they'd like to be named. climbOS won't start without this.",
        options: [
          { value: "yes", label: "I have permission to quote these customers" },
          { value: "no", label: "Not yet" },
        ],
        required: true,
      },
      {
        key: "naming",
        kind: "choice",
        label: "Name them as",
        options: [
          { value: "first_name", label: "First name", detail: "“Ann”" },
          { value: "initials", label: "Initials", detail: "“A. L.”" },
          { value: "anonymous", label: "A happy customer" },
        ],
      },
      channelsInput(p, facts),
      ...timeInputs(),
      { key: "link", kind: "text", label: "Link each post to", help: "The page where people book or buy." },
    );
    if (!connectedNetworks(facts).length) specs.push(SOCIAL_INPUT);
    return specs;
  },
  steps: (p) => {
    const n = picked(p).length;
    return [
      { id: "stories", action: "insights.stories", params: { ids: picked(p), naming: p.naming, permission: p.permission, weekday: p.weekday, hour: p.hour } },
      { id: "draft", action: "content.draft", params: { from: "stories", channels: p.channels, link: p.link, max: n } },
      { id: "approve", action: "content.request_publish", params: { from: "draft", expected: n } },
      { id: "testimonials", action: "insights.testimonials", params: { from: "stories" } },
    ];
  },
});

export const contentRecipes = [planSteadyHelpfulContent, shareCustomerStories];
