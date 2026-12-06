// A campaign's settings (outreach_batches.settings), their defaults and checks.
// Mirrors public.outreach_settings_problem() in 20261130260000_outreach_engine.sql.

import { isTimeZone, type SendWindow } from "./time";

export type Subsequence = { label: string; steps: { subject?: string | null; body: string; delay_days: number }[] };

export type CampaignSettings = {
  schedule?: { days?: number[]; start_minute?: number; end_minute?: number; time_zone?: string | null; recipient_time?: boolean };
  /** New people a day across all the campaign's mailboxes. */
  daily_limit?: number;
  stop_on_reply?: boolean;
  stop_on_auto_reply?: boolean;
  /** Stop everyone at a company when one person there replies. */
  stop_company_on_reply?: boolean;
  /** Gmail to Google-hosted recipients, Outlook to Microsoft-hosted, when possible. */
  provider_matching?: boolean;
  text_only?: boolean;
  track_opens?: boolean;
  track_clicks?: boolean;
  /** Send to addresses the check called risky (catch-all and the like). Invalid ones never. */
  allow_risky?: boolean;
  /** Send to catch-all addresses (the server accepts every address). Not set: as allow_risky. */
  allow_catch_all?: boolean;
  auto_winner?: { enabled?: boolean; metric?: "replies" | "positive"; min_sample?: number };
  subsequences?: Subsequence[];
  ai_first_line?: boolean;
};

export type ResolvedSettings = {
  window: Omit<SendWindow, "timeZone"> & { timeZone: string | null; recipientTime: boolean };
  dailyLimit: number | null;
  stopOnReply: boolean;
  stopOnAutoReply: boolean;
  stopCompanyOnReply: boolean;
  providerMatching: boolean;
  textOnly: boolean;
  trackOpens: boolean;
  trackClicks: boolean;
  allowRisky: boolean;
  allowCatchAll: boolean;
  autoWinner: { enabled: boolean; metric: "replies" | "positive"; minSample: number };
  subsequences: Subsequence[];
};

/** Defaults: weekdays 9:00 to 17:00 in the recipient's time zone when known, open tracking off. */
export function resolveSettings(s: CampaignSettings | null | undefined, fallbackTimeZone: string | null): ResolvedSettings {
  const v = s ?? {};
  const sched = v.schedule ?? {};
  // Tracking needs HTML, so text-only wins when both are asked for.
  const textOnly = v.text_only ?? !(v.track_opens || v.track_clicks);
  return {
    window: {
      days: sched.days?.length ? [...sched.days] : [1, 2, 3, 4, 5],
      startMinute: sched.start_minute ?? 540,
      endMinute: sched.end_minute ?? 1020,
      timeZone: isTimeZone(sched.time_zone) ? sched.time_zone : fallbackTimeZone,
      recipientTime: sched.recipient_time ?? true,
    },
    dailyLimit: typeof v.daily_limit === "number" ? v.daily_limit : null,
    stopOnReply: v.stop_on_reply ?? true,
    stopOnAutoReply: v.stop_on_auto_reply ?? false,
    stopCompanyOnReply: v.stop_company_on_reply ?? true,
    providerMatching: v.provider_matching ?? true,
    textOnly,
    trackOpens: !textOnly && (v.track_opens ?? false),
    trackClicks: v.track_clicks ?? false,
    allowRisky: v.allow_risky ?? false,
    allowCatchAll: v.allow_catch_all ?? v.allow_risky ?? false,
    autoWinner: { enabled: v.auto_winner?.enabled ?? true, metric: v.auto_winner?.metric ?? "replies", minSample: v.auto_winner?.min_sample ?? 100 },
    subsequences: v.subsequences ?? [],
  };
}

const BOOLEANS = ["stop_on_reply", "stop_on_auto_reply", "stop_company_on_reply", "provider_matching", "text_only", "track_opens", "track_clicks", "allow_risky", "allow_catch_all", "ai_first_line"] as const;
const KEYS = new Set<string>(["schedule", "daily_limit", "auto_winner", "subsequences", ...BOOLEANS]);

/** What's wrong with the settings, or null. */
export function settingsProblem(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "The campaign settings are not valid.";
  const s = raw as Record<string, unknown>;
  for (const k of Object.keys(s)) if (!KEYS.has(k)) return `Unknown campaign setting: ${k}.`;
  for (const k of BOOLEANS) if (k in s && typeof s[k] !== "boolean") return "A campaign setting is not valid.";
  if ("daily_limit" in s && (typeof s.daily_limit !== "number" || s.daily_limit < 1 || s.daily_limit > 5000)) return "The campaign's daily limit is 1 to 5,000.";
  if ("schedule" in s) {
    const sc = s.schedule as Record<string, unknown> | null;
    if (!sc || typeof sc !== "object") return "The schedule is not valid.";
    if ("days" in sc && (!Array.isArray(sc.days) || sc.days.length < 1 || sc.days.length > 7 || sc.days.some((d) => !Number.isInteger(d) || (d as number) < 1 || (d as number) > 7)))
      return "Pick at least one sending day.";
    const start = (sc.start_minute ?? 480) as number;
    const end = (sc.end_minute ?? 1080) as number;
    if (typeof start !== "number" || typeof end !== "number" || start < 0 || start > 1439 || end < 1 || end > 1440) return "Pick sending hours.";
    if (end <= start) return "Sending has to end after it starts.";
    if (sc.time_zone !== undefined && sc.time_zone !== null && !isTimeZone(String(sc.time_zone))) return "Pick a time zone from the list.";
  }
  if ("auto_winner" in s) {
    const w = s.auto_winner as Record<string, unknown> | null;
    if (!w || typeof w !== "object") return "The winner setting is not valid.";
    if ("min_sample" in w && (typeof w.min_sample !== "number" || w.min_sample < 20 || w.min_sample > 10000)) return "Pick a winner after 20 to 10,000 emails per version.";
    if ("metric" in w && w.metric !== "replies" && w.metric !== "positive") return "The winner is picked on replies or interested replies.";
  }
  if ("subsequences" in s) {
    const subs = s.subsequences;
    if (!Array.isArray(subs) || subs.length > 3) return "At most three follow-on sequences.";
    for (const sub of subs as Record<string, unknown>[]) {
      if (!sub || typeof sub.label !== "string" || !/^[a-z0-9_]{1,40}$/.test(sub.label)) return "Each follow-on sequence starts from a reply label.";
      const steps = sub.steps;
      if (!Array.isArray(steps) || steps.length < 1 || steps.length > 3) return "A follow-on sequence has 1 to 3 emails, each with a message and a wait of 1 to 30 days.";
      for (const st of steps as Record<string, unknown>[]) {
        if (!st || typeof st.body !== "string" || !st.body.trim() || st.body.length > 5000 || typeof st.delay_days !== "number" || st.delay_days < 1 || st.delay_days > 30)
          return "A follow-on sequence has 1 to 3 emails, each with a message and a wait of 1 to 30 days.";
      }
    }
  }
  return null;
}
