// Outreach batches (sent from the owner's mailbox through OpenOutreach):
// template variables, rendering, step checks, and how a lead's state in
// OpenOutSend maps to a climbOS outreach item. Pure functions, shared by the
// web app (preview, checks) and the worker (what is actually pushed).

export const OUTREACH_VARIABLES = ["first_name", "last_name", "full_name", "company", "title", "website", "city"] as const;
export type OutreachVariable = (typeof OUTREACH_VARIABLES)[number];
export type OutreachVars = Partial<Record<OutreachVariable, string>>;

/** One email: the first has a subject; follow-ups wait delay_days working days after the previous one. */
export type OutreachStep = { subject?: string; body: string; delay_days?: number };

export type OutreachFooter = { senderName: string; postalAddress: string };

export const MAX_STEPS = 3;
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
  if (steps.length > MAX_STEPS) return "At most one opener and two follow-ups.";
  for (const [i, raw] of steps.entries()) {
    const s = (raw ?? {}) as Partial<OutreachStep>;
    const body = typeof s.body === "string" ? s.body : "";
    if (!body.trim()) return "Every email needs a message.";
    if (body.length > MAX_BODY) return "Keep each email under 5,000 characters.";
    if (i === 0) {
      const subject = typeof s.subject === "string" ? s.subject : "";
      if (!subject.trim()) return "The first email needs a subject.";
      if (subject.length > MAX_SUBJECT) return "Keep the subject under 200 characters.";
      if (subject.includes("\n")) return "The subject must be one line.";
    } else if (!Number.isInteger(s.delay_days) || s.delay_days! < 1 || s.delay_days! > 30) {
      return "Follow-ups wait 1 to 30 working days.";
    }
    const unknown = unknownVariables(`${i === 0 ? (s.subject ?? "") : ""}\n${body}`);
    if (unknown.length) return `Unknown variable: {{${unknown[0]}}}. Use ${OUTREACH_VARIABLES.map((v) => `{{${v}}}`).join(", ")}.`;
  }
  return null;
}

export type ComposedEmails = { subject: string; bodies: string[] };

/**
 * The exact emails one person gets: subject and every body rendered, each body
 * ending with the sender name and postal address. OpenOutSend adds its own
 * "reply stop" line and unsubscribe header after that.
 */
export function composeEmails(steps: OutreachStep[], vars: OutreachVars, footer: OutreachFooter): ComposedEmails | { missing: OutreachVariable[] } {
  const missing = new Set<OutreachVariable>();
  const take = (t: string) => {
    const r = renderTemplate(t, vars);
    r.missing.forEach((m) => missing.add(m));
    return r.text;
  };
  const subject = take(steps[0]?.subject ?? "").replace(/\s+/g, " ").trim();
  const sign = `${footer.senderName.trim()}\n${footer.postalAddress.trim()}`;
  const bodies = steps.map((s) => `${take(s.body).trim()}\n\n--\n${sign}`);
  if (missing.size) return { missing: [...missing] };
  return { subject, bodies };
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
// The bridge connection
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
    return "Enter the bridge's full URL, for example http://climbos-oo-acme.internal:8080.";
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
