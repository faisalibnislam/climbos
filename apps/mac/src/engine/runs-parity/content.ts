// Parity fixtures for the content, insights, ads and experiments areas of @climbos/runs (runs-content.json) and their
// part of the scenario world.

import { fitText, postSlots, questionsIn, slotLabel, templateCopy, type Weekday } from "../../../../../packages/runs/src/actions/content";
import { fixFor, nameFor, type Naming } from "../../../../../packages/runs/src/actions/insights";
import { money, platformBrief, suggestCap } from "../../../../../packages/runs/src/actions/ads";
import { currentOffer, experimentPlan, withOffer } from "../../../../../packages/runs/src/actions/experiments";
import { checkCopy } from "../../../../../packages/runs/src/ai/copy";
import { analyseFeedback } from "../../../../../packages/insights/src/feedback";
import type { CopyInput } from "../../../../../packages/runs/src/content-types";
import { RUNS_FUNCTIONS, type Fake, type Seed } from "./index";

const byId = (v: unknown, keepId: boolean) =>
  new Map(
    (Array.isArray(v) ? v : []).map((x: Record<string, unknown>) => {
      const { id, ...rest } = x;
      return [id as string, keepId ? x : rest];
    }),
  );

/** The fake world's content, insights, ads and experiments fields, from the JSON seed. */
export function seedContent(s: Seed): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if ("feedback" in s) out.feedback = byId(s.feedback, true);
  if ("posts" in s) out.posts = byId(s.posts, false);
  if ("pages" in s) out.pages = byId(s.pages, true);
  if ("experiments" in s) out.experiments = byId(s.experiments, false);
  for (const k of ["social", "timeZone", "adAccounts", "adCap", "isOwner", "adAlerts", "copying"]) if (k in s) out[k] = s[k];
  return out;
}

/** Posts, pages, experiments, the ad cap and alerts, and the copy asked for, after a scenario. */
export function snapshotContent(f: Fake, out: Record<string, unknown>): void {
  const w = f.world;
  out.posts = [...w.posts.entries()].map(([id, p]) => ({ id, ...p }));
  out.pages = [...w.pages.values()];
  out.experiments = [...w.experiments.entries()].map(([id, e]) => ({ id, ...e }));
  out.adCap = w.adCap;
  out.adAlerts = w.adAlerts;
  out.copies = w.copies;
}

export const FUNCTIONS: Record<string, (input: never) => unknown> = {
  steps: (i: never) => RUNS_FUNCTIONS.steps!(i),
  estimate: (i: never) => RUNS_FUNCTIONS.estimate!(i),
  scenario: (i: never) => RUNS_FUNCTIONS.scenario!(i),
  postSlots: (i: { count: number; weeks: number; weekday: Weekday; hour: number; from: string; now: string; tz: string | null; taken: string[] }) =>
    postSlots({ ...i, from: new Date(i.from), now: new Date(i.now) }),
  slotLabel: (i: { iso: string; tz: string | null }) => slotLabel(i.iso, i.tz),
  questionsIn: (i: { texts: string[]; max?: number }) => questionsIn(i.texts, i.max),
  fitText: (i: { text: string; max: number; link?: string | null }) => fitText(i.text, i.max, i.link),
  templateCopy: (i: CopyInput) => templateCopy(i),
  nameFor: (i: { author: string | null; naming: Naming }) => nameFor(i.author, i.naming),
  fixFor: (i: { label: string; quotes: string[] }) => fixFor(i.label, i.quotes),
  money: (i: { minor: number; currency: string }) => money(i.minor, i.currency),
  suggestCap: (i: { last30: number; existing: number | null }) => suggestCap(i.last30, i.existing),
  currentOffer: (data: unknown) => currentOffer(data),
  withOffer: (i: { data: unknown; headline: string; subheadline: string }) => withOffer(i.data, { headline: i.headline, subheadline: i.subheadline }),
  experimentPlan: (page: { views: number; responses: number } | null) => experimentPlan(page),
  platformBrief: (i: { platforms: ("meta" | "google")[]; cap: number; currency: string }) => platformBrief(i.platforms, i.cap, i.currency),
  analyseFeedback: (items: { id: string; text: string; rating: number | null; createdAt: string; source: string | null }[]) => {
    const a = analyseFeedback(items);
    return {
      negative: a.sentiment.negative,
      themes: a.themes.map((t) => ({ key: t.key, label: t.label, count: t.count, share: t.share, score: t.score, sentiment: t.sentiment, negative: t.negative, quotes: t.quotes.map((q) => ({ id: q.id, text: q.text, sentiment: q.sentiment })) })),
      items: a.items.map((i) => ({ id: i.id, sentiment: i.sentiment, themes: i.themes })),
    };
  },
  checkCopy: (i: { raw: { title: string; body: string }; input: CopyInput }) => checkCopy(i.raw, i.input),
};
