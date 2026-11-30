// Content calendar actions: plan posts on a steady weekly rhythm, draft them
// (AI with checks, or copy written by code) into the calendar as drafts, and
// ask for approval to schedule them.
//
// Nothing is posted by a run. content_items are made as drafts; only an
// approval (request_content_publish, one per post so each stays editable in
// Content) schedules a post, and the posting runner checks that approval's
// hash before it posts anything.

import { z } from "zod";
import { DRAFT_CREDITS, SECONDS } from "../limits";
import { cleanText, count, day, flag, isUuid, line, oneOf, phrases, url } from "../schemas";
import { NETWORK_LABELS, NETWORK_MAX, SOCIAL_NETWORKS, type ContentDraft, type Copy, type CopyInput, type SocialNetwork } from "../content-types";
import type { ActionContext, DraftInput } from "../types";
import { defineAction, joined, mapLimit, outputOf, plural } from "./define";

export const CONTENT_LIMITS = { posts: 12, blogs: 4, weeks: 4, stories: 6 } as const;

// ---------------------------------------------------------------------------
// When to post
// ---------------------------------------------------------------------------

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const WEEKDAY_LABELS: Record<Weekday, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };

/** Minutes east of UTC for a time zone at a moment (Intl, no libraries). Unknown zones count as UTC. */
export function zoneOffset(at: number, tz: string | null): number {
  if (!tz) return 0;
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
        .formatToParts(new Date(at))
        .filter((p) => p.type !== "literal")
        .map((p) => [p.type, Number(p.value)]),
    ) as Record<string, number>;
    const asUtc = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour! % 24, parts.minute!, parts.second!);
    return Math.round((asUtc - at) / 60_000);
  } catch {
    return 0;
  }
}

/** The UTC instant of a local wall-clock time in `tz`. */
export function localToUtc(y: number, m: number, d: number, hour: number, tz: string | null): Date {
  const guess = Date.UTC(y, m - 1, d, hour, 0, 0);
  let t = guess - zoneOffset(guess, tz) * 60_000;
  t = guess - zoneOffset(t, tz) * 60_000;
  return new Date(t);
}

const DAY_MS = 86_400_000;
/** Days after the weekday for the 1st, 2nd, 3rd… post in a week. */
const SPREAD = [0, 2, 4, 1, 3, 5, 6];

/**
 * Post times: `count` posts over `weeks` weeks, on the weekday (and days
 * spread from it when there's more than one a week), at `hour` local time,
 * starting on or after `from`, never in the next 24 hours, and moved an hour
 * on when that hour already has a post.
 */
export function postSlots(o: { count: number; weeks: number; weekday: Weekday; hour: number; from: Date; now: Date; tz: string | null; taken: readonly string[] }): string[] {
  if (o.count <= 0) return [];
  const perWeek = Math.max(1, Math.ceil(o.count / Math.max(1, o.weeks)));
  const earliest = Math.max(o.from.getTime(), o.now.getTime() + DAY_MS);
  const start = new Date(earliest);
  const want = WEEKDAYS.indexOf(o.weekday);
  // Monday-based weekday of the start date.
  const dow = (start.getUTCDay() + 6) % 7;
  const first = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()) + ((want - dow + 7) % 7) * DAY_MS;
  const hourKey = (t: number) => new Date(t).toISOString().slice(0, 13);
  const busy = new Set(o.taken.map((t) => hourKey(Date.parse(t))).filter((k) => k.length === 13));
  const out: number[] = [];
  for (let week = 0; out.length < o.count && week < o.weeks + 8; week++) {
    for (let i = 0; i < perWeek && out.length < o.count; i++) {
      const dayStart = new Date(first + (week * 7 + SPREAD[i % SPREAD.length]!) * DAY_MS);
      let t = localToUtc(dayStart.getUTCFullYear(), dayStart.getUTCMonth() + 1, dayStart.getUTCDate(), o.hour, o.tz).getTime();
      if (t < earliest) continue;
      for (let n = 0; n < 6 && busy.has(hourKey(t)); n++) t += 3_600_000;
      busy.add(hourKey(t));
      out.push(t);
    }
  }
  return out.sort((a, b) => a - b).map((t) => new Date(t).toISOString());
}

/** "Tue 3 Dec, 10:00" in the time zone (UTC when none). */
export function slotLabel(iso: string, tz: string | null): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: tz ?? "UTC", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

// ---------------------------------------------------------------------------
// What to post about
// ---------------------------------------------------------------------------

/** One planned post: when, what kind, what about, and a customer's words for stories. */
export type PostPlan = {
  at: string;
  kind: "social" | "blog";
  topic: string;
  quote?: { feedbackId: string; text: string; author: string | null; rating: number | null; name: string } | null;
};

export type PostPlanOutput = { items: PostPlan[]; timeZone: string | null };

/** Questions customers asked: sentences ending in "?" (6 to 160 characters), newest first, without repeats. */
export function questionsIn(texts: readonly string[], max = 6): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of texts) {
    for (const s of t.split(/(?<=[?!.])\s+/)) {
      const q = cleanText(s, 200);
      if (!q.endsWith("?") || q.length < 12 || q.length > 160) continue;
      const k = q.toLowerCase().replace(/[^a-z0-9 ]/g, "");
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(q);
      if (out.length >= max) return out;
    }
  }
  return out;
}

const timeParams = {
  weekday: oneOf(WEEKDAYS, "tue"),
  hour: count(6, 21, 10),
  startOn: day(),
  /** Weekly repeats: start the week after the furthest post already planned. */
  continueAfterPlanned: flag(false),
};

async function slotsFor(ctx: ActionContext, p: { weekday: Weekday; hour: number; startOn: string | null; continueAfterPlanned: boolean }, n: number, weeks: number) {
  const tz = await ctx.services.content.timeZone();
  const now = ctx.now();
  const horizon = new Date(now.getTime() + (weeks + 6) * 7 * DAY_MS).toISOString();
  const taken = await ctx.services.content.taken(now.toISOString(), horizon);
  let from = p.startOn ? new Date(`${p.startOn}T00:00:00Z`) : now;
  if (p.continueAfterPlanned && taken.length) {
    const last = Math.max(...taken.map((t) => Date.parse(t)).filter(Number.isFinite));
    if (Number.isFinite(last)) from = new Date(Math.max(from.getTime(), last + DAY_MS));
  }
  return { tz, slots: postSlots({ count: n, weeks, weekday: p.weekday, hour: p.hour, from, now, tz, taken }) };
}

export const planPosts = defineAction({
  key: "content.plan",
  title: "Plan posts on a weekly rhythm from themes and customers' questions",
  params: z.object({
    themes: phrases(8, 120),
    posts: count(0, CONTENT_LIMITS.posts, 4),
    blogs: count(0, CONTENT_LIMITS.blogs, 0),
    weeks: count(1, CONTENT_LIMITS.weeks, 4),
    useQuestions: flag(true),
    ...timeParams,
  }),
  estimate: (p) => {
    const n = p.posts + p.blogs;
    const what = [p.posts ? plural(p.posts, "post", "posts") : "", p.blogs ? plural(p.blogs, "blog draft", "blog drafts") : ""].filter(Boolean).join(" and ");
    return {
      credits: 0,
      aiCredits: 0,
      seconds: SECONDS.write,
      text: n ? `Plan ${what} over the next ${plural(p.weeks, "week", "weeks")}, from ${WEEKDAY_LABELS[p.weekday]} at ${String(p.hour).padStart(2, "0")}:00, about ${p.themes.length ? joined(p.themes.slice(0, 3).map((t) => `“${t}”`)) : "what your customers ask"}` : "Nothing to plan",
      counts: { posts: p.posts, blogs: p.blogs },
    };
  },
  async run(p, ctx) {
    const n = p.posts + p.blogs;
    if (!n) return { output: { items: [], timeZone: null } satisfies PostPlanOutput, summary: "Nothing to plan." };
    const questions = p.useQuestions ? questionsIn((await ctx.services.insights.feedback({ kind: "all", limit: 300, days: 365 })).map((f) => f.text), 6) : [];
    // Questions first (they're what customers really ask), then the themes.
    const topics = [...questions, ...p.themes];
    if (!topics.length) throw new Error("Add at least one theme to write about.");
    const { tz, slots } = await slotsFor(ctx, p, n, p.weeks);
    // Spread blogs out: one every few slots.
    const blogEvery = p.blogs ? Math.max(1, Math.floor(n / p.blogs)) : 0;
    let blogs = 0;
    const items: PostPlan[] = slots.map((at, i) => {
      const isBlog = blogEvery > 0 && blogs < p.blogs && i % blogEvery === blogEvery - 1;
      if (isBlog) blogs++;
      return { at, kind: isBlog ? "blog" : "social", topic: topics[i % topics.length]! };
    });
    // Too few slots for every blog: the last posts become blogs.
    for (let i = items.length - 1; i >= 0 && blogs < p.blogs; i--) if (items[i]!.kind === "social") (items[i]!.kind = "blog"), blogs++;
    const asked = items.filter((i) => questions.includes(i.topic)).length;
    return {
      output: { items, timeZone: tz } satisfies PostPlanOutput,
      summary: `Planned ${plural(items.length, "piece", "pieces")} from ${slotLabel(items[0]!.at, tz)} to ${slotLabel(items[items.length - 1]!.at, tz)}${tz ? "" : " (UTC: set your time zone in Settings)"}${asked ? `; ${asked === 1 ? "1 answers a question a customer asked" : `${asked} answer questions customers asked`}` : ""}.`,
    };
  },
});

// ---------------------------------------------------------------------------
// Drafting
// ---------------------------------------------------------------------------

/** Cuts text at a sentence (or word) boundary to fit `max`, keeping a link at the end when given. */
export function fitText(text: string, max: number, link?: string | null): string {
  const tail = link ? `\n\n${link}` : "";
  const room = max - tail.length;
  const body = text.replace(/\s+\n/g, "\n").trim();
  if (body.length <= room) return `${body}${tail}`;
  const cut = body.slice(0, room);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf(".\n"), cut.lastIndexOf("?\n"));
  const word = cut.lastIndexOf(" ");
  const end = sentence > room * 0.4 ? sentence + 1 : word > 0 ? word : room;
  return `${cut.slice(0, end).trim()}${sentence > room * 0.4 ? "" : "…"}${tail}`;
}

const upperFirst = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** Copy written by code, used without AI or when the AI draft failed its checks. */
export function templateCopy(input: CopyInput): Copy {
  const me = input.sender.business;
  const who = input.sender.customers || "our customers";
  const topic = input.topic.replace(/\?$/, "");
  const asked = input.topic.endsWith("?");
  switch (input.kind) {
    case "blog":
      return {
        ai: false,
        title: upperFirst(asked ? input.topic : topic).slice(0, 80),
        body: `${asked ? `People often ask us: “${input.topic}”` : `A few thoughts on ${topic}.`} At ${me} we work with ${who} every week, so here is a plain answer.\n\n[Write your answer here: what you'd tell a customer who asked you in person.]\n\nIf you'd like to talk it through, get in touch.`,
      };
    case "story":
      return { ai: false, title: "What a customer said", body: `We love hearing from the people we work with. Here's what one of them told us:` };
    case "review_reply": {
      const r = input.quote?.rating ?? null;
      const unhappy = r !== null ? r <= 3 : /\b(not|never|bad|poor|rude|late|slow|worst|disappoint)/i.test(input.quote?.text ?? "");
      const name = input.quote?.author?.split(/\s+/)[0];
      return unhappy
        ? { ai: false, title: "Reply", body: `${name ? `${name}, thank` : "Thank"} you for telling us about this, and we're sorry it wasn't what you expected. We'd like to put it right: please get in touch with us directly so we can talk it through.` }
        : { ai: false, title: "Reply", body: `${name ? `Thank you, ${name}` : "Thank you"}. We're really glad you took the time to share this, and we look forward to seeing you again.` };
    }
    case "offer_headline":
      return { ai: false, title: upperFirst(topic).slice(0, 80), body: `${upperFirst(topic)}. Get in touch and we'll take it from there.` };
    default:
      return {
        ai: false,
        title: upperFirst(topic).slice(0, 80),
        body: asked
          ? `A question we hear a lot: “${input.topic}” Ask us and we'll give you a straight answer, with no obligation.`
          : `${upperFirst(topic)}: it's something we help ${who} with every week at ${me}. If it's on your mind, get in touch and we'll talk it through.`,
      };
  }
}

/** Writes one piece: AI when available and it passes its checks, else the template. */
export async function writeOne(ctx: ActionContext, input: CopyInput, state: { noCredits: boolean; ai: number }): Promise<Copy> {
  const out = state.noCredits ? null : await ctx.services.copy.write(input);
  if (out?.ok) {
    state.ai++;
    return out.copy;
  }
  if (out && !out.ok && out.credits) state.noCredits = true;
  return templateCopy(input);
}

/** The story post: the model's (or template's) framing, then the customer's exact words and how they asked to be named. */
export function storyBody(intro: string, quote: NonNullable<PostPlan["quote"]>): string {
  return `${intro.trim()}\n\n“${quote.text.trim()}”\n— ${quote.name}`;
}

export type DraftPostsOutput = { contentIds: string[]; social: string[]; blogs: string[]; ai: number; templates: number };

const channelList = z.unknown().optional().transform((v) => [...new Set((Array.isArray(v) ? v : []).filter((c): c is SocialNetwork => (SOCIAL_NETWORKS as readonly unknown[]).includes(c)))]);

export const draftPosts = defineAction({
  key: "content.draft",
  title: "Draft planned posts into the calendar as drafts (AI with checks, else written by code)",
  params: z.object({
    from: line(40, "plan"),
    channels: channelList,
    link: url(),
    /** The most pieces this step drafts (and the estimate's credits). */
    max: count(0, CONTENT_LIMITS.posts + CONTENT_LIMITS.blogs, 4),
  }),
  estimate: (p) => ({
    credits: p.max * DRAFT_CREDITS,
    aiCredits: p.max * DRAFT_CREDITS,
    seconds: Math.ceil(p.max / SECONDS.draftParallel) * SECONDS.draftEach + SECONDS.write,
    text: p.max ? `Write ${plural(p.max, "draft", "drafts")}${p.channels.length ? ` for ${joined(p.channels.map((c) => NETWORK_LABELS[c]))}` : ""} and put them in the calendar` : "Nothing to write",
    counts: { drafts: p.max },
  }),
  async run(p, ctx) {
    const { items, timeZone } = outputOf<PostPlanOutput>(ctx, p.from);
    const list = items.slice(0, p.max);
    const none: DraftPostsOutput = { contentIds: [], social: [], blogs: [], ai: 0, templates: 0 };
    if (!list.length) return { output: none, summary: "Nothing to write." };
    const connected = new Set((await ctx.services.content.channels()).filter((c) => c.status === "connected").map((c) => c.network));
    const channels = p.channels.filter((c) => connected.has(c));
    const dropped = p.channels.filter((c) => !connected.has(c));
    if (list.some((i) => i.kind === "social") && !channels.length) {
      throw new Error("Connect a social account in Content first (LinkedIn, Facebook, X, Threads or Bluesky), then try again.");
    }
    const sender: DraftInput["sender"] = await ctx.services.sender();
    const state = { noCredits: false, ai: 0 };
    let done = 0;
    let skipped = 0;
    const made = await mapLimit(list, SECONDS.draftParallel, async (item) => {
      const kind: CopyInput["kind"] = item.kind === "blog" ? "blog" : item.quote ? "story" : "post";
      const longest = Math.min(...(item.kind === "blog" ? [4000] : channels.map((c) => NETWORK_MAX[c])), kind === "blog" ? 4000 : 1300);
      const copy = await writeOne(ctx, { kind, sender, topic: item.topic, quote: item.quote ? { text: item.quote.text, author: null, rating: item.quote.rating } : null, link: p.link, maxLength: kind === "story" ? 300 : Math.max(200, longest) }, state);
      const body = item.quote ? storyBody(copy.body, item.quote) : copy.body;
      const channelText: ContentDraft["channelText"] = {};
      let main = body;
      // A customer's words are never cut: a network too short for the whole story is left out of that post.
      let postChannels = channels;
      if (item.kind === "social" && item.quote) {
        postChannels = channels.filter((c) => body.length <= NETWORK_MAX[c]);
        if (!postChannels.length) skipped++;
        const withLink = p.link ? `${body}\n\n${p.link}` : body;
        main = postChannels.every((c) => withLink.length <= NETWORK_MAX[c]) ? withLink : body;
        for (const c of postChannels) if (withLink !== main && withLink.length <= NETWORK_MAX[c]) channelText[c] = withLink;
      } else if (item.kind === "social") {
        main = fitText(body, Math.max(...channels.map((c) => NETWORK_MAX[c])), p.link);
        for (const c of channels) {
          const t = fitText(body, NETWORK_MAX[c], p.link);
          if (t !== main) channelText[c] = t;
        }
      } else if (p.link) {
        main = `${body}\n\n${p.link}`;
      }
      const title = cleanText(copy.title, 120) || cleanText(item.topic, 120) || "Post";
      const draft: ContentDraft = { title, body: main.slice(0, 20000), kind: item.kind, channels: item.kind === "social" ? postChannels : [], channelText, scheduledAt: item.at };
      const { id } = await ctx.services.content.create(draft);
      await ctx.record({ kind: "content_item", ref: id, label: `${item.kind === "blog" ? "Blog draft" : "Post"}: ${title}`.slice(0, 200), link: `calendar/${id}` });
      done++;
      ctx.progress(`${done} of ${list.length} written`, (done / list.length) * 95);
      return { id, kind: item.kind, live: item.kind === "social" && postChannels.length > 0 };
    });
    const templates = made.length - state.ai;
    const social = made.filter((m) => m.live).map((m) => m.id);
    const blogs = made.filter((m) => m.kind === "blog").map((m) => m.id);
    return {
      output: { contentIds: made.map((m) => m.id), social, blogs, ai: state.ai, templates } satisfies DraftPostsOutput,
      summary: [
        `Put ${plural(made.length, "draft", "drafts")} in your calendar${timeZone === null ? " (times in UTC)" : ""}.`,
        blogs.length ? `${plural(blogs.length, "blog draft is", "blog drafts are")} for your own website: climbOS can't publish blogs, so post ${blogs.length === 1 ? "it" : "them"} there.` : "",
        templates ? `${templates} ${templates === 1 ? "was" : "were"} written from a template${state.noCredits ? " (the reserved credits ran out)" : ""}; check ${templates === 1 ? "it" : "them"} before approving.` : "",
        skipped ? `${plural(skipped, "story is", "stories are")} too long for your networks, so ${skipped === 1 ? "it stays a draft" : "they stay drafts"}: pick a channel in Content.` : "",
        dropped.length ? `${joined(dropped.map((c) => NETWORK_LABELS[c]))} ${dropped.length === 1 ? "isn't" : "aren't"} connected, so ${dropped.length === 1 ? "it was" : "they were"} left out.` : "",
      ].filter(Boolean).join(" "),
    };
  },
});

// ---------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------

export const requestPublish = defineAction({
  key: "content.request_publish",
  title: "Ask for approval to schedule the drafted posts (one approval per post, sent together)",
  params: z.object({ from: line(40, "draft"), expected: count(0, CONTENT_LIMITS.posts, 0) }),
  estimate: (p) => ({
    credits: 0,
    aiCredits: 0,
    seconds: SECONDS.write,
    approval: p.expected > 0,
    text: p.expected ? `Send the ${plural(p.expected, "post", "posts")} to Approvals: nothing is posted until you approve` : "Nothing to send for approval",
  }),
  async run(p, ctx) {
    const { social } = outputOf<DraftPostsOutput>(ctx, p.from);
    const ids = social.filter(isUuid);
    if (!ids.length) return { output: { approvals: 0, failed: 0 }, summary: "No posts to send for approval." };
    let approvals = 0;
    const problems: string[] = [];
    for (const id of ids) {
      try {
        await ctx.services.content.requestPublish(id);
        approvals++;
      } catch (e) {
        problems.push(e instanceof Error ? e.message : String(e));
      }
    }
    if (!approvals && problems.length) throw new Error(problems[0]!);
    return {
      output: { approvals, failed: problems.length },
      summary: `${plural(approvals, "post waits", "posts wait")} in Approvals. Edit any of them in Content first; nothing is posted until you approve.${problems.length ? ` ${problems.length} couldn't be sent: ${problems[0]}` : ""}`,
    };
  },
});

export const contentActions = [planPosts, draftPosts, requestPublish];
