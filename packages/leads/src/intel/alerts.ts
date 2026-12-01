// Alerts (docs/intelligence-plan.md, step 4): which events become alerts, how
// strong each is, and what it says. Pure: the worker (apps/worker/src/tasks/alerts.ts)
// gathers the candidates from evidence, scores and score history and tender
// matches, and public.record_intel_alerts() stores them once per event key, so
// a rerun never alerts twice.
//
// Every alert rests on stored evidence: a signal, a score history, a tender
// match. Nothing is estimated here; the strength is the evidence's own strength
// and confidence (or the band, the match score, the size of the jump).

import { DEFAULT_STRENGTH } from "../intent/kinds";
import { BAND_LABEL, type Band } from "./bands";
import { categoryOf } from "./taxonomy";
import type { MonitorRules } from "./monitor";

export const ALERT_TYPES = ["high_value_signal", "intent_band", "tender", "funding", "leadership", "job_post", "tech_replacement", "expansion", "score_jump", "website_intent"] as const;
export type AlertType = (typeof ALERT_TYPES)[number];
export const isAlertType = (v: unknown): v is AlertType => typeof v === "string" && (ALERT_TYPES as readonly string[]).includes(v);

export const ALERT_TYPE_LABEL: Record<AlertType, string> = {
  high_value_signal: "High-value signal",
  intent_band: "Newly High or Very High intent",
  tender: "New tender match",
  funding: "Funding",
  leadership: "Leadership change",
  job_post: "Relevant job post",
  tech_replacement: "Technology replaced",
  expansion: "Expansion",
  score_jump: "Opportunity score jump",
  website_intent: "Buying intent on your website",
};

export const ALERT_TYPE_HELP: Record<AlertType, string> = {
  high_value_signal: "Any other strong buying signal, such as a launch, new advertising or a budget.",
  intent_band: "A company's intent rises into High or Very High.",
  tender: "An open tender that mentions your offer, or one a tracked company published.",
  funding: "A company raised money or filed a funding round.",
  leadership: "Executives joined or left.",
  job_post: "A job post that matches your keywords or offer.",
  tech_replacement: "A company swapped one tool for another in the same group.",
  expansion: "New locations, offices or markets.",
  score_jump: "The opportunity score rose sharply within a week.",
  website_intent: "Someone from the company asked for a demo, a quote or contact, or kept coming back to buying pages on your own website.",
};

export const ALERT_LEVELS = ["low", "medium", "high", "very_high"] as const;
export type AlertLevel = (typeof ALERT_LEVELS)[number];
export const ALERT_LEVEL_LABEL: Record<AlertLevel, string> = { low: "Low", medium: "Medium", high: "High", very_high: "Very High" };
/** The lowest strength of each level. */
export const LEVEL_FLOOR: Record<AlertLevel, number> = { low: 0, medium: 0.45, high: 0.65, very_high: 0.85 };

export function levelOf(strength: number): AlertLevel {
  if (strength >= LEVEL_FLOOR.very_high) return "very_high";
  if (strength >= LEVEL_FLOOR.high) return "high";
  if (strength >= LEVEL_FLOOR.medium) return "medium";
  return "low";
}

const levelRank = (l: AlertLevel) => ALERT_LEVELS.indexOf(l);
export const atLeast = (l: AlertLevel, min: AlertLevel) => levelRank(l) >= levelRank(min);

export type AlertTypeRule = { on: boolean; min: AlertLevel };
export type AlertRules = { types: Record<AlertType, AlertTypeRule>; scoreJump: number };

export const DEFAULT_SCORE_JUMP = 20;
export const DEFAULT_ALERT_RULES: AlertRules = {
  types: {
    high_value_signal: { on: true, min: "high" },
    intent_band: { on: true, min: "high" },
    tender: { on: true, min: "medium" },
    funding: { on: true, min: "medium" },
    leadership: { on: true, min: "medium" },
    job_post: { on: true, min: "medium" },
    tech_replacement: { on: true, min: "medium" },
    expansion: { on: true, min: "medium" },
    score_jump: { on: true, min: "medium" },
    website_intent: { on: true, min: "high" },
  },
  scoreJump: DEFAULT_SCORE_JUMP,
};

/** Rules from what is stored ({ types: { t: { on, min } }, score_jump }); missing parts are the defaults. Keep in step with alert_rules_clean(). */
export function cleanAlertRules(raw: unknown): AlertRules {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const types = { ...DEFAULT_ALERT_RULES.types };
  const t = r.types && typeof r.types === "object" ? (r.types as Record<string, unknown>) : {};
  for (const type of ALERT_TYPES) {
    const v = t[type] as { on?: unknown; min?: unknown } | undefined;
    if (!v || typeof v !== "object") continue;
    types[type] = {
      on: typeof v.on === "boolean" ? v.on : types[type].on,
      min: (ALERT_LEVELS as readonly unknown[]).includes(v.min) ? (v.min as AlertLevel) : types[type].min,
    };
  }
  const jump = typeof r.score_jump === "number" && Number.isFinite(r.score_jump) ? Math.round(r.score_jump) : DEFAULT_SCORE_JUMP;
  return { types, scoreJump: Math.min(60, Math.max(5, jump)) };
}

/** What to store: only types that differ from the defaults, and the jump when it isn't the default. */
export function alertRulesToStore(r: AlertRules): Record<string, unknown> {
  const types: Record<string, AlertTypeRule> = {};
  for (const t of ALERT_TYPES) {
    const d = DEFAULT_ALERT_RULES.types[t];
    if (r.types[t].on !== d.on || r.types[t].min !== d.min) types[t] = r.types[t];
  }
  return { ...(Object.keys(types).length ? { types } : {}), ...(r.scoreJump !== DEFAULT_SCORE_JUMP ? { score_jump: r.scoreJump } : {}) };
}

// ---------------------------------------------------------------------------
// Candidates (gathered by the worker) and drafts (stored)
// ---------------------------------------------------------------------------

export type SignalCandidate = {
  id: string;
  companyId: string;
  companyName: string;
  kind: string;
  /** company_signals.source ("site" for the team's own websites, step 3). */
  source?: string | null;
  strength: number | null;
  confidence: number | null;
  relevance: number | null;
  title: string;
  reason: string | null;
  detail: Record<string, unknown> | null;
  at: string | null;
};

export type IntentCandidate = { companyId: string; companyName: string; band: Band; intent: number; streakStart: string };
export type JumpCandidate = { companyId: string; companyName: string; from: number; to: number; fromDay: string; day: string };
export type TenderCandidate = { tenderId: string; title: string; buyer: string | null; score: number; deadline: string | null; companyId: string | null; terms: string[] };

export type AlertCandidates = {
  signals: SignalCandidate[];
  intent: IntentCandidate[];
  jumps: JumpCandidate[];
  tenders: TenderCandidate[];
  /** Company ids with a score-jump alert in the last week (no second one yet). */
  recentJumps?: ReadonlySet<string>;
};

export type AlertDraft = {
  type: AlertType;
  event_key: string;
  strength: number;
  level: AlertLevel;
  company_id: string | null;
  signal_id: string | null;
  tender_id: string | null;
  title: string;
  body: string | null;
  page: string;
  evidence: Record<string, unknown>;
};

export type AlertContext = { rules: AlertRules; monitor: MonitorRules; keywords: readonly string[]; watchOff?: ReadonlySet<string> };

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const round3 = (x: number) => Math.round(x * 1000) / 1000;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const companyPage = (id: string) => `leads/companies/${id}`;

/** A signal's alert strength: its own strength (or the kind's default), lowered by low confidence. */
export function signalStrength(s: Pick<SignalCandidate, "kind" | "strength" | "confidence">): number {
  const base = s.strength ?? (DEFAULT_STRENGTH as Record<string, number>)[s.kind] ?? 0.5;
  const conf = s.confidence === null || s.confidence === undefined ? 1 : 0.5 + 0.5 * clamp(s.confidence);
  return round3(clamp(base) * conf);
}

/** Whether a job post is relevant: scored relevant by the engine, or its words match the keywords. */
export function relevantJobPost(s: Pick<SignalCandidate, "relevance" | "title" | "reason" | "detail">, keywords: readonly string[]): boolean {
  if (s.relevance !== null && s.relevance !== undefined && s.relevance >= 0.5) return true;
  const text = `${s.title} ${s.reason ?? ""} ${JSON.stringify(s.detail?.roles ?? s.detail?.titles ?? "")}`.toLowerCase();
  return keywords.some((k) => k.trim().length >= 3 && text.includes(k.trim().toLowerCase()));
}

/** The alert type of a signal, or null when it doesn't alert (an irrelevant job post). */
export function signalAlertType(s: SignalCandidate, keywords: readonly string[]): AlertType | null {
  switch (s.kind) {
    case "funding":
      return "funding";
    case "leadership":
      return "leadership";
    case "expansion":
      return "expansion";
    case "hiring":
      return relevantJobPost(s, keywords) ? "job_post" : null;
    case "tool_change":
      return s.detail?.change === "replaced" ? "tech_replacement" : "high_value_signal";
    case "tender":
      // A tracked company's tender: the tender match alerts for it (one alert per tender).
      return null;
    case "engagement":
      // The team's own websites (step 3): identified visitors' High and Very High days (a demo, quote or
      // contact request, pricing visits). Other engagement (opens, clicks) is the activity feed, not news.
      return s.source === "site" && (s.detail?.band === "high" || s.detail?.band === "very_high") ? "website_intent" : null;
    default:
      return "high_value_signal";
  }
}

const SIGNAL_VERB: Partial<Record<AlertType, string>> = {
  funding: "raised money",
  leadership: "has a leadership change",
  expansion: "is expanding",
  job_post: "posted a relevant job",
  tech_replacement: "replaced a tool",
};

const SITE_WORDS: Record<string, string> = {
  demo_request: "asked for a demo on your website",
  contact_request: "asked for a quote or contact on your website",
};

/** Turns candidates into alerts, keeping only the types that are on and strong enough, and the watched categories. */
export function buildAlerts(c: AlertCandidates, ctx: AlertContext): AlertDraft[] {
  const out: AlertDraft[] = [];
  const keep = (type: AlertType, strength: number) => {
    const rule = ctx.rules.types[type];
    return rule.on && atLeast(levelOf(strength), rule.min);
  };

  for (const s of c.signals) {
    if (ctx.watchOff?.has(s.kind)) continue;
    const category = categoryOf(s.kind);
    if (ctx.monitor.categories.length && !(ctx.monitor.categories as string[]).includes(category)) continue;
    const type = signalAlertType(s, ctx.keywords);
    if (!type) continue;
    const strength = signalStrength(s);
    if (!keep(type, strength)) continue;
    const what = SIGNAL_VERB[type];
    const from = typeof s.detail?.previous_tool === "string" ? s.detail.previous_tool : null;
    const to = typeof s.detail?.tool === "string" ? s.detail.tool : null;
    const siteWords = type === "website_intent" && typeof s.detail?.signal === "string" ? SITE_WORDS[s.detail.signal] : undefined;
    const title =
      type === "tech_replacement" && from && to
        ? `${s.companyName} replaced ${from} with ${to}`
        : siteWords
          ? `${s.companyName} ${siteWords}`
          : what
            ? `${s.companyName} ${what}`
            : type === "website_intent"
              ? `${s.companyName} on your website: ${s.title}`
              : `${s.companyName}: ${s.title}`;
    out.push({
      type,
      event_key: `signal:${s.id}`,
      strength,
      level: levelOf(strength),
      company_id: s.companyId,
      signal_id: s.id,
      tender_id: null,
      title: cut(title, 200),
      body: cut((s.reason?.trim() || s.title).trim(), 500) || null,
      page: companyPage(s.companyId),
      evidence: { signal_ids: [s.id], kind: s.kind, category, at: s.at },
    });
  }

  for (const i of c.intent) {
    if (i.band !== "high" && i.band !== "very_high") continue;
    const strength = i.band === "very_high" ? 0.95 : 0.75;
    if (!keep("intent_band", strength)) continue;
    out.push({
      type: "intent_band",
      event_key: `intent:${i.companyId}:${i.streakStart}`,
      strength,
      level: levelOf(strength),
      company_id: i.companyId,
      signal_id: null,
      tender_id: null,
      title: cut(`${i.companyName} is now ${BAND_LABEL[i.band]} on intent`, 200),
      body: `Intent score ${i.intent}.`,
      page: companyPage(i.companyId),
      evidence: { intent: i.intent, band: i.band, since: i.streakStart },
    });
  }

  for (const j of c.jumps) {
    const delta = j.to - j.from;
    if (delta < ctx.rules.scoreJump || c.recentJumps?.has(j.companyId)) continue;
    const strength = round3(clamp(j.to / 100 + delta / 100));
    if (!keep("score_jump", strength)) continue;
    out.push({
      type: "score_jump",
      event_key: `jump:${j.companyId}:${j.day}`,
      strength,
      level: levelOf(strength),
      company_id: j.companyId,
      signal_id: null,
      tender_id: null,
      title: cut(`${j.companyName}'s opportunity score rose ${delta} points`, 200),
      body: `From ${j.from} on ${j.fromDay} to ${j.to}.`,
      page: companyPage(j.companyId),
      evidence: { from: j.from, to: j.to, from_day: j.fromDay, day: j.day },
    });
  }

  for (const t of c.tenders) {
    const strength = round3(clamp(t.score));
    if (!keep("tender", strength)) continue;
    const due = t.deadline ? ` Deadline ${t.deadline.slice(0, 10)}.` : "";
    out.push({
      type: "tender",
      event_key: `tender:${t.tenderId}`,
      strength,
      level: levelOf(strength),
      company_id: t.companyId,
      signal_id: null,
      tender_id: t.tenderId,
      title: cut(`New tender: ${t.title}`, 200),
      body: cut(`${t.buyer ? `${t.buyer}.` : ""}${t.terms.length ? ` Mentions ${t.terms.slice(0, 3).join(", ")}.` : ""}${due}`.trim(), 500) || null,
      page: "leads/tenders",
      evidence: { tender_id: t.tenderId, score: t.score, terms: t.terms.slice(0, 10), deadline: t.deadline },
    });
  }
  return out;
}

/**
 * The day a company's current High-or-better intent streak began, from its daily history
 * (oldest first) and today's score: the day after the last day below the High threshold.
 * Null when it isn't High now, or the streak began more than `freshDays` ago (not new).
 */
export function intentStreakStart(history: readonly { day: string; intent: number | null }[], today: string, current: number, highFloor: number, freshDays = 7): string | null {
  if (current < highFloor) return null;
  const days = history.filter((h) => h.day < today).sort((a, b) => a.day.localeCompare(b.day));
  let start = today;
  for (let i = days.length - 1; i >= 0; i -= 1) {
    const h = days[i]!;
    if (h.intent === null || h.intent < highFloor) break;
    start = h.day;
  }
  const age = (Date.parse(today) - Date.parse(start)) / 86_400_000;
  return age <= freshDays ? start : null;
}

// ---------------------------------------------------------------------------
// Delivery: the daily digest and macOS notifications
// ---------------------------------------------------------------------------

export type DigestItem = { workspace_slug: string; workspace_name: string; type: string; level: string; title: string; body: string | null; link: string; created_at: string };

/** The digest email (plain text): grouped by workspace, strongest first, with links and where to stop it. Null when there is nothing. */
export function digestEmail(items: readonly DigestItem[], opts: { name: string | null; appUrl: string }): { subject: string; text: string } | null {
  if (!items.length) return null;
  const hello = opts.name?.trim() ? `Hi ${opts.name.trim().split(/\s+/)[0]},` : "Hi,";
  const bySpace = new Map<string, DigestItem[]>();
  for (const i of items) bySpace.set(i.workspace_slug, [...(bySpace.get(i.workspace_slug) ?? []), i]);
  const lines: string[] = [hello, "", `${items.length === 1 ? "1 new alert" : `${items.length} new alerts`} since your last digest.`];
  for (const [, list] of bySpace) {
    lines.push("", `${list[0]!.workspace_name}`);
    for (const i of list) {
      const level = ALERT_LEVEL_LABEL[i.level as AlertLevel] ?? i.level;
      const type = isAlertType(i.type) ? ALERT_TYPE_LABEL[i.type] : i.type;
      lines.push(`- ${i.title} (${type}, ${level})`);
      if (i.body) lines.push(`  ${i.body}`);
      if (i.link.startsWith("/") && !i.link.startsWith("//")) lines.push(`  ${opts.appUrl}${i.link}`);
    }
  }
  const slug = items[0]!.workspace_slug;
  lines.push("", "—", `You get this once a day because the alert digest is on. Turn it off or mute alerts: ${opts.appUrl}/app/${slug}/settings/notifications`);
  const top = items[0]!;
  const subject = items.length === 1 ? top.title : `${items.length} new alerts: ${top.title}`;
  return { subject: cut(subject, 150), text: lines.join("\n") };
}

export type MacAlert = { id: string; workspaceSlug: string; type: string; level: string; title: string; body: string | null; link: string };
export type MacNotification = { title: string; body: string; link: string };

/** macOS notifications for alerts that arrived together: High and above only; more than `groupOver` become one summary that opens the alerts list. */
export function macNotificationsFor(alerts: readonly MacAlert[], groupOver = 3): MacNotification[] {
  const strong = alerts.filter((a) => a.level === "high" || a.level === "very_high");
  if (!strong.length) return [];
  if (strong.length <= groupOver) {
    return strong.map((a) => ({ title: a.title, body: a.body ?? (isAlertType(a.type) ? ALERT_TYPE_LABEL[a.type] : "New alert"), link: a.link }));
  }
  const slugs = [...new Set(strong.map((a) => a.workspaceSlug))];
  const names = strong.slice(0, 2).map((a) => a.title);
  return [
    {
      title: `${strong.length} new alerts`,
      body: cut(`${names.join("; ")}${strong.length > 2 ? ` and ${strong.length - 2} more` : ""}`, 200),
      link: slugs.length === 1 ? `/app/${slugs[0]}/leads/signals?view=alerts` : "/app",
    },
  ];
}
