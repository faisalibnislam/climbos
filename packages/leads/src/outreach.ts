// Outreach batches, sent through climbOS managed sending (the shared
// OpenOutreach bridge and its mailbox pool) or the workspace's own Gmail or
// Outlook mailbox: template variables, rendering, step checks, the pool's
// warm-up, the sending window, and how a lead's state in OpenOutSend maps to a
// climbOS outreach item. Pure functions, shared by the web app (preview,
// checks, admin console) and the worker (what is actually sent).

// first_line: a personal opening line climbOS wrote for the person (outreach_personalise), shown in Approvals.
export const OUTREACH_VARIABLES = ["first_name", "last_name", "full_name", "company", "title", "website", "city", "first_line"] as const;
export type OutreachVariable = (typeof OUTREACH_VARIABLES)[number];
export type OutreachVars = Partial<Record<OutreachVariable, string>>;

/**
 * One email in a sequence. The first needs a subject. Follow-ups wait
 * delay_days after the previous email: working days (Monday to Friday) unless
 * business_days is false. A follow-up without its own subject is
 * "Re: <first subject>" in the same thread; one with a different subject
 * starts a new thread from the same mailbox.
 */
export type OutreachStep = { subject?: string; body: string; delay_days?: number; business_days?: boolean; type?: "email" | "task"; task?: TaskStepKind };

/**
 * A follow-up can be a task instead of an email (G24): someone on the team does it by hand, then marks the task done
 * and the person moves on. climbOS never does these itself. The step's body says what to do.
 */
export const TASK_STEP_KINDS = ["linkedin_visit", "linkedin_message", "call", "other"] as const;
export type TaskStepKind = (typeof TASK_STEP_KINDS)[number];
export const TASK_STEP_LABEL: Record<TaskStepKind, string> = {
  linkedin_visit: "Visit their LinkedIn profile",
  linkedin_message: "Message them on LinkedIn",
  call: "Call them",
  other: "Other task",
};
export const MAX_TASK = 1000;
export const isTaskStep = (s: { type?: string } | null | undefined) => s?.type === "task";

export type OutreachFooter = { senderName: string; postalAddress: string };

/** The first email and up to four follow-ups (supabase/migrations/20261130130000_outreach_sequences.sql). */
export const MAX_STEPS = 5;
export const MAX_BODY = 5000;
export const MAX_SUBJECT = 200;

// {{ first_name }} or {{ first_name | there }} (a fallback when the value is missing).
const TOKEN = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\|\s*([^{}]*?)\s*)?\}\}/g;

const isVariable = (v: string): v is OutreachVariable => (OUTREACH_VARIABLES as readonly string[]).includes(v);

/** Variables a template names that climbOS doesn't know. */
export function unknownVariables(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(TOKEN)) if (!isVariable(m[1]!)) out.add(m[1]!);
  return [...out];
}

/** Fills {{ variables }}. Missing values use the fallback after "|", or are reported as missing. */
export function renderTemplate(text: string, vars: OutreachVars): { text: string; missing: OutreachVariable[] } {
  const missing = new Set<OutreachVariable>();
  const out = text.replace(TOKEN, (whole, name: string, fallback?: string) => {
    if (!isVariable(name)) return whole;
    const value = vars[name]?.trim();
    if (value) return value;
    if (fallback !== undefined && fallback !== "") return fallback;
    missing.add(name);
    return "";
  });
  return { text: out, missing: [...missing] };
}

/** What's wrong with a batch's steps, or null. Mirrors public.outreach_steps_problem() and adds variable checks. */
export function stepsProblem(steps: unknown): string | null {
  if (!Array.isArray(steps) || steps.length === 0) return "Write the first email.";
  if (steps.length > MAX_STEPS) return "At most one first email and four follow-ups.";
  for (const [i, raw] of steps.entries()) {
    const s = (raw ?? {}) as Partial<OutreachStep>;
    const body = typeof s.body === "string" ? s.body : "";
    if (s.type !== undefined && s.type !== null && s.type !== "email" && s.type !== "task") return "A step is not valid.";
    if (s.type === "task") {
      if (i === 0) return "The first step is always an email.";
      if (!(TASK_STEP_KINDS as readonly string[]).includes(s.task ?? "")) return "Choose what the task is: LinkedIn visit, LinkedIn message, call or other.";
      if (!body.trim()) return "Say what to do in each task.";
      if (body.length > MAX_TASK) return "Keep each task under 1,000 characters.";
      if (((s as { variants?: unknown[] }).variants ?? []).length) return "A task has no versions.";
      if (!Number.isInteger(s.delay_days) || s.delay_days! < 1 || s.delay_days! > 30) return "Follow-ups wait 1 to 30 days.";
      continue;
    }
    if (!body.trim()) return "Every email needs a message.";
    if (body.length > MAX_BODY) return "Keep each email under 5,000 characters.";
    if (s.subject !== undefined && s.subject !== null && typeof s.subject !== "string") return "A subject is not valid.";
    const subject = typeof s.subject === "string" ? s.subject : "";
    if (i === 0 && !subject.trim()) return "The first email needs a subject.";
    if (subject.length > MAX_SUBJECT) return "Keep the subject under 200 characters.";
    if (subject.includes("\n")) return "The subject must be one line.";
    if (i > 0) {
      if (!Number.isInteger(s.delay_days) || s.delay_days! < 1 || s.delay_days! > 30) return "Follow-ups wait 1 to 30 days.";
      if (s.business_days !== undefined && s.business_days !== null && typeof s.business_days !== "boolean") return "A step is not valid.";
    }
    const unknown = unknownVariables(`${subject}\n${body}`);
    if (unknown.length) return `Unknown variable: {{${unknown[0]}}}. Use ${OUTREACH_VARIABLES.map((v) => `{{${v}}}`).join(", ")}.`;
  }
  return null;
}

/** One person's own first email (outreach_items.message), written for them by a playbook run and editable in Approvals. */
export type PersonalMessage = { subject: string; body: string };

/** The steps one person gets: the batch's, with their own first email when they have one. */
export function itemSteps(steps: OutreachStep[], message: PersonalMessage | null | undefined): OutreachStep[] {
  if (!message || typeof message.subject !== "string" || typeof message.body !== "string" || !message.subject.trim() || !message.body.trim()) return steps;
  return [{ ...(steps[0] ?? {}), subject: message.subject, body: message.body }, ...steps.slice(1)];
}

/** "Re: <first subject>" for a follow-up without a subject of its own. */
export function replySubject(firstSubject: string): string {
  const s = firstSubject.trim();
  return /^re:\s/i.test(s) ? s : `Re: ${s}`;
}

/** A subject without its "Re:" / "Fwd:" prefixes, for telling whether two subjects thread together. */
function baseSubject(s: string): string {
  return s.replace(/^\s*((re|fwd?|aw|sv)\s*:\s*)+/i, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** How long a follow-up waits, in words: "3 working days", "1 day". */
export function waitLabel(step: Pick<OutreachStep, "delay_days" | "business_days">): string {
  const n = Number(step.delay_days ?? 0);
  const unit = step.business_days === false ? (n === 1 ? "day" : "days") : n === 1 ? "working day" : "working days";
  return `${n} ${unit}`;
}

export type ComposedEmails = {
  /** The first email's subject. */
  subject: string;
  bodies: string[];
  /** Every step's subject, rendered: follow-ups without their own are "Re: <first subject>". */
  subjects: string[];
  /** Per step: true when it goes in the first email's thread (the first email, and follow-ups whose subject matches it). */
  threaded: boolean[];
};

/** The line every email ends with when there is a signed unsubscribe link. */
export function unsubscribeLine(url: string): string {
  return `Not interested? Unsubscribe here and you won't hear from us again: ${url}`;
}

/**
 * The exact emails one person gets: subject and every body rendered, each body
 * ending with the sender name and postal address and, when given, a signed
 * unsubscribe link. Managed sending (OpenOutSend) adds its own "reply stop"
 * line and unsubscribe header after that.
 */
export function composeEmails(
  steps: OutreachStep[],
  vars: OutreachVars,
  footer: OutreachFooter,
  opts: { unsubscribeUrl?: string } = {},
): ComposedEmails | { missing: OutreachVariable[] } {
  const missing = new Set<OutreachVariable>();
  const take = (t: string) => {
    const r = renderTemplate(t, vars);
    r.missing.forEach((m) => missing.add(m));
    return r.text;
  };
  const subject = take(steps[0]?.subject ?? "").replace(/\s+/g, " ").trim();
  const sign = `${footer.senderName.trim()}\n${footer.postalAddress.trim()}`;
  const optOut = opts.unsubscribeUrl ? `\n\n${unsubscribeLine(opts.unsubscribeUrl)}` : "";
  // The first email says where the address was found and how to object (outreach_items.vars.notice,
  // written by create_outreach_batch, migration 20261129320000).
  const notice = (vars as Record<string, unknown>).notice;
  const told = typeof notice === "string" && notice.trim() ? `\n\n${notice.trim().slice(0, 600)}` : "";
  // A task step (G24) isn't sent, so its instructions don't need the person's details.
  const bodies = steps.map((s, i) => `${take(isTaskStep(s) ? "" : s.body).trim()}\n\n--\n${sign}${i === 0 ? told : ""}${optOut}`);
  const subjects = steps.map((s, i) => {
    if (i === 0) return subject;
    const own = take(isTaskStep(s) ? "" : (s.subject ?? "")).replace(/\s+/g, " ").trim();
    return own || replySubject(subject);
  });
  const threaded = subjects.map((s, i) => i === 0 || baseSubject(s) === baseSubject(subject));
  if (missing.size) return { missing: [...missing] };
  return { subject, bodies, subjects, threaded };
}

// ---------------------------------------------------------------------------
// Sending channels
// ---------------------------------------------------------------------------

export type OutreachChannel = "managed" | "gmail" | "outlook";

export const CHANNEL_LABEL: Record<OutreachChannel, string> = {
  managed: "climbOS managed sending",
  gmail: "Gmail",
  outlook: "Outlook",
};

/** The From display name on managed mail: "Ann at Acme via climbOS" (one line, at most 120 characters). */
export function managedFromName(senderName: string): string {
  const name = senderName.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 108);
  return name ? `${name} via climbOS` : "climbOS";
}

// ---------------------------------------------------------------------------
// The managed mailbox pool: warm-up
// ---------------------------------------------------------------------------

/**
 * First contacts a day for each warm-up stage (1 to 5). A new mailbox starts at
 * stage 1. OpenOutSend also measures its own warm-safe capacity from the Sent
 * folder (from 5 a day, ×1.25 a day); the bridge sends the smaller of the two.
 */
export const WARMUP_STAGE_CAPS = [5, 10, 20, 30, 40] as const;

export type PoolMailboxStatus = "active" | "paused" | "retired";

/** The cap climbOS hands the bridge for one box: 0 unless active, else the smaller of the admin's cap and the stage's. */
export function poolMailboxCap(m: { daily_cap: number; warmup_stage: number; status: PoolMailboxStatus | string }): number {
  if (m.status !== "active") return 0;
  const stage = Math.min(Math.max(Math.trunc(m.warmup_stage) || 1, 1), WARMUP_STAGE_CAPS.length);
  return Math.max(0, Math.min(m.daily_cap, WARMUP_STAGE_CAPS[stage - 1]!));
}

export type WarmupDecision = { action: "hold" } | { action: "advance"; stage: number } | { action: "pause"; reason: string };

/** Bounce rate that pauses a pool mailbox (over at least MIN_SAMPLE sends in 7 days). */
export const PAUSE_BOUNCE_RATE = 0.08;
/** Opt-out (unsubscribe, "stop") rate that pauses a pool mailbox. */
export const PAUSE_OPT_OUT_RATE = 0.05;
const MIN_SAMPLE = 20;
const ADVANCE_BOUNCE_RATE = 0.03;
const ADVANCE_OPT_OUT_RATE = 0.02;
const STAGE_DAYS = 7;

/**
 * What the worker does with an active pool mailbox's warm-up, from its last 7
 * days: pause it when bounces or opt-outs run high, move it up a stage after a
 * clean week at the current stage with real volume, otherwise hold.
 */
export function warmupDecision(m: {
  warmup_stage: number;
  stage_changed_at: string | Date;
  sent_7d: number;
  bounced_7d: number;
  opted_out_7d: number;
  now?: Date;
}): WarmupDecision {
  const now = m.now ?? new Date();
  const sent = Math.max(0, m.sent_7d);
  if (sent >= MIN_SAMPLE) {
    if (m.bounced_7d / sent >= PAUSE_BOUNCE_RATE) return { action: "pause", reason: `Bounces were ${Math.round((m.bounced_7d / sent) * 100)}% of sends in the last 7 days.` };
    if (m.opted_out_7d / sent >= PAUSE_OPT_OUT_RATE) return { action: "pause", reason: `Opt-outs were ${Math.round((m.opted_out_7d / sent) * 100)}% of sends in the last 7 days.` };
  }
  if (m.warmup_stage >= WARMUP_STAGE_CAPS.length) return { action: "hold" };
  const days = (now.getTime() - new Date(m.stage_changed_at).getTime()) / 86_400_000;
  const stageCap = WARMUP_STAGE_CAPS[Math.max(0, m.warmup_stage - 1)]!;
  const enoughVolume = sent >= Math.max(MIN_SAMPLE, stageCap * 3);
  if (days >= STAGE_DAYS && enoughVolume && m.bounced_7d / sent < ADVANCE_BOUNCE_RATE && m.opted_out_7d / sent < ADVANCE_OPT_OUT_RATE) {
    return { action: "advance", stage: m.warmup_stage + 1 };
  }
  return { action: "hold" };
}

// ---------------------------------------------------------------------------
// Own mailbox: the sending window and pacing
// ---------------------------------------------------------------------------

/** Working hours for own-mailbox sends, in the business's time zone (Monday to Friday). */
export const SEND_WINDOW = { startHour: 8, endHour: 18 } as const;

function localParts(now: Date, timeZone: string): { weekday: number; hour: number; minute: number } {
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "UTC";
  }
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { weekday, hour: Number(get("hour")), minute: Number(get("minute")) };
}

/** True on a weekday between 08:00 and 18:00 where the business is (UTC when its time zone is unknown). */
export function inSendWindow(now: Date, timeZone: string | null | undefined): boolean {
  const p = localParts(now, timeZone || "UTC");
  return p.weekday >= 1 && p.weekday <= 5 && p.hour >= SEND_WINDOW.startHour && p.hour < SEND_WINDOW.endHour;
}

/** How many first emails to send in this 10-minute run so the day's allowance spreads over the window instead of going out at once. */
export function firstEmailsThisRun(remainingToday: number, now: Date, timeZone: string | null | undefined, runMinutes = 10): number {
  if (remainingToday <= 0 || !inSendWindow(now, timeZone)) return 0;
  const p = localParts(now, timeZone || "UTC");
  const minutesLeft = Math.max(runMinutes, (SEND_WINDOW.endHour - p.hour) * 60 - p.minute);
  const runsLeft = Math.max(1, Math.floor(minutesLeft / runMinutes));
  return Math.min(remainingToday, Math.max(1, Math.ceil(remainingToday / runsLeft)));
}

/** `from` plus n working days (Monday to Friday), at the same time of day, in UTC. */
export function addWorkingDays(from: Date, n: number): Date {
  const d = new Date(from.getTime());
  let left = Math.max(0, Math.trunc(n));
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) left -= 1;
  }
  return d;
}

/** How many people in a batch lack a variable the templates use without a fallback. */
export function missingCounts(steps: OutreachStep[], people: OutreachVars[]): Partial<Record<OutreachVariable, number>> {
  const counts: Partial<Record<OutreachVariable, number>> = {};
  const footer = { senderName: "x", postalAddress: "x" };
  for (const p of people) {
    const r = composeEmails(steps, p, footer);
    if ("missing" in r) for (const m of r.missing) counts[m] = (counts[m] ?? 0) + 1;
  }
  return counts;
}

// ---------------------------------------------------------------------------
// The managed bridge (set up by platform staff in the admin console)
// ---------------------------------------------------------------------------

/**
 * What's wrong with a bridge URL, or null. Plain http is allowed only on Fly's
 * private network (*.internal, *.flycast) or this machine, where WireGuard or
 * the loopback carries it; anywhere else the token would cross the internet in
 * the clear.
 */
export function bridgeUrlProblem(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return "Enter the bridge's full URL, for example http://climbos-outreach.internal:8080.";
  }
  if (u.username || u.password) return "Leave the token out of the URL.";
  if (u.search || u.hash) return "Leave query strings out of the URL.";
  const privateHost = /\.(internal|flycast)$/.test(u.hostname) || ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol === "http:" && !privateHost) return "Use https, or the app's private Fly address (*.internal).";
  if (u.protocol !== "http:" && u.protocol !== "https:") return "Use an http or https URL.";
  return null;
}

/** A bridge token: long, random, URL-safe (what `openssl rand -hex 32` prints). */
export function bridgeTokenProblem(token: string): string | null {
  const t = token.trim();
  if (t.length < 32) return "Use a token of at least 32 characters (openssl rand -hex 32).";
  if (t.length > 200 || !/^[A-Za-z0-9._~-]+$/.test(t)) return "Use letters, digits and - _ . ~ only.";
  return null;
}

// ---------------------------------------------------------------------------
// Results from the bridge
// ---------------------------------------------------------------------------

export type OutreachItemStatus = "queued" | "pushed" | "emailed" | "replied" | "opted_out" | "bounced" | "finished" | "stopped" | "skipped";

export const TERMINAL_ITEM_STATUSES: readonly OutreachItemStatus[] = ["replied", "opted_out", "bounced", "finished", "stopped", "skipped"];

/** One lead as the bridge reports it (infra/openoutreach/bridge, GET-style POST /v1/results). */
export type BridgeLead = {
  lead_id: string;
  /** OpenOutSend's DealState: "Ready to Email" | "Emailed" | "Completed". */
  state: string;
  /** OpenOutSend's Outcome when Completed: unsubscribed, undeliverable, unresponsive, missed, ... */
  outcome?: string | null;
  stop?: boolean;
  emailed_at?: string | null;
  replied_at?: string | null;
  /** A worded "stop" / "unsubscribe" in a reply (the bridge also suppresses the address). */
  stop_requested?: boolean;
  reply_excerpt?: string | null;
  /** The pool mailbox the thread went out from. */
  mailbox?: string | null;
};

/** The climbOS item status a bridge lead is in. */
export function itemStatusFromBridge(l: BridgeLead): { status: OutreachItemStatus; outcome: string | null } {
  const outcome = l.outcome ? String(l.outcome) : null;
  if (outcome === "unsubscribed" || l.stop_requested) return { status: "opted_out", outcome: outcome ?? "asked_to_stop" };
  if (outcome === "undeliverable") return { status: "bounced", outcome };
  if (l.replied_at) return { status: "replied", outcome };
  if (l.stop) return { status: "stopped", outcome: outcome ?? "stopped" };
  if (l.state === "Completed") return { status: "finished", outcome };
  if (l.emailed_at || l.state === "Emailed") return { status: "emailed", outcome };
  return { status: "pushed", outcome };
}

/** Plain-language label for an item status. */
export const ITEM_STATUS_LABEL: Record<OutreachItemStatus, string> = {
  queued: "Waiting",
  pushed: "Queued to send",
  emailed: "Emailed",
  replied: "Replied",
  opted_out: "Asked to stop",
  bounced: "Bounced",
  finished: "No reply",
  stopped: "Stopped",
  skipped: "Skipped",
};

/** Plain-language reasons a person's sequence ended or was skipped (outreach_items.outcome). */
export const OUTCOME_LABEL: Record<string, string> = {
  no_reply: "no reply",
  undeliverable: "bounced",
  unsubscribed: "unsubscribed",
  suppressed: "on a do-not-contact list",
  email_invalid: "address marked invalid",
  not_business: "no longer a business contact",
  email_changed: "their address changed",
  consent_withdrawn: "consent withdrawn",
  erased: "erased",
  cancelled: "batch cancelled",
  stopped_manually: "stopped by you",
  rejected_by_mailbox: "your mailbox refused it",
  approval_changed: "approval no longer matched",
  contacted_recently: "contacted recently",
  asked_to_stop: "asked to stop",
  check_sent_folder: "check your Sent folder",
};

export const outcomeLabel = (outcome: string | null | undefined): string | null =>
  !outcome ? null : (OUTCOME_LABEL[outcome] ?? (outcome.startsWith("missing_") ? `no ${outcome.slice(8).replace("_", " ")}` : outcome.replaceAll("_", " ")));

export type ItemProgress = { label: string; detail: string | null; next: string | null };

/**
 * Where one person is in the sequence: "Step 2 of 3" with the next send date,
 * "Waiting for the first email", or why it ended ("Stopped: replied after
 * step 2"). Dates are ISO strings; next is the next send's ISO time, if any.
 */
export function itemProgress(
  it: { status: OutreachItemStatus; steps_sent: number; next_send_at: string | null; outcome: string | null },
  totalSteps: number,
): ItemProgress {
  const total = Math.max(1, totalSteps);
  const sent = Math.max(0, Math.min(it.steps_sent ?? 0, total));
  const after = sent > 0 ? ` after step ${sent}` : "";
  switch (it.status) {
    case "queued":
      return { label: "Waiting for the first email", detail: total > 1 ? `${total} steps` : null, next: null };
    case "pushed":
      return { label: "Queued to send", detail: null, next: null };
    case "emailed":
      return sent >= total
        ? { label: `Step ${sent} of ${total} sent`, detail: "last step; finishes if there's no reply", next: null }
        : { label: `Step ${sent} of ${total} sent`, detail: `next: step ${sent + 1}`, next: it.next_send_at };
    case "replied":
      return { label: `Stopped: replied${after}`, detail: null, next: null };
    case "bounced":
      return { label: `Stopped: bounced${after}`, detail: null, next: null };
    case "opted_out":
      return { label: `Stopped: asked to stop${after}`, detail: null, next: null };
    case "finished":
      return { label: `Finished: no reply to ${sent} ${sent === 1 ? "email" : "emails"}`, detail: null, next: null };
    case "stopped":
      return { label: `Stopped${after}`, detail: outcomeLabel(it.outcome), next: null };
    case "skipped":
      return { label: "Skipped", detail: outcomeLabel(it.outcome), next: null };
  }
}
