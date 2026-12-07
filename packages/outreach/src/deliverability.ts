// Per-mailbox deliverability health for the mailbox sheet and the
// Deliverability page (owner's decisions G26 and G27, 2026-12-07): the
// warm-up stage, what warm-up plans to send today, blocklist status, the
// domain's SPF, DKIM and DMARC checks, and the one next step that matters
// most. Pure: the pages pass in what the database already holds.

import type { BlocklistResult } from "./dnsbl";
import type { DomainCheck } from "./dns";
import { cappedToday, rampBase, warmupProgress } from "./warmup";

export type WarmupStageInput = {
  /** The platform switch outreach_warmup_enabled. */
  available: boolean;
  enabled: boolean;
  /** Whether climbOS may move mail out of spam in this mailbox (the 'modify' capability). */
  canModify: boolean;
  /** The mailbox needs a new sign-in (status 'error'). */
  needsSignIn: boolean;
  /** The team's other switched-on mailboxes (and warm-up seeds) on another domain. */
  partners: number;
  startedAt: Date | null;
  slow: boolean;
  target: number;
  /** Warm-up emails that landed somewhere, and those in spam, the last 14 days. */
  delivered14d: number;
  spam14d: number;
};

export type WarmupStage = {
  stage: "unavailable" | "off" | "sign_in" | "no_partner" | "needs_attention" | "warming" | "ready";
  label: string;
  tone: "neutral" | "info" | "good" | "warn";
  /** 1-based day and the length of the ramp; day 0 when not started. */
  day: number;
  of: number;
  readyAt: Date | null;
  /** What warm-up plans to send today (about; the engine varies it a little), within the own-mailbox limits. */
  planToday: number;
  /** The next thing to do, in a sentence, or null when there's nothing to do. */
  next: string | null;
};

/** Where one mailbox's warm-up is, and what to do next. */
export function warmupStage(s: WarmupStageInput, now: Date): WarmupStage {
  const p = warmupProgress(s.startedAt, now, s.slow);
  const base = { day: s.enabled ? p.day : 0, of: p.of, readyAt: s.enabled ? p.readyAt : null, planToday: 0 };
  if (!s.available) return { ...base, stage: "unavailable", label: "Switched off", tone: "neutral", next: "Warm-up is switched off for the whole team in Admin › Outreach engine." };
  if (!s.enabled) return { ...base, stage: "off", label: "Off", tone: "neutral", next: "Switch on warm-up for this mailbox. An Owner or Admin can do it from the mailbox's settings." };
  if (s.needsSignIn || !s.canModify) return { ...base, stage: "sign_in", label: "Needs attention", tone: "warn", next: "Sign in to this mailbox again so warm-up can send and move its emails out of spam." };
  if (s.partners <= 0)
    return { ...base, stage: "no_partner", label: "Waiting for a partner", tone: "warn", next: "Switch on warm-up for another of your mailboxes on a different domain. Warm-up only writes to your team's own mailboxes." };
  const dayIndex = s.startedAt ? Math.max(0, Math.floor((now.getTime() - s.startedAt.getTime()) / 86_400_000)) : 0;
  const planToday = cappedToday(rampBase(dayIndex, s.target, s.slow), s.partners);
  if (s.delivered14d >= 5 && s.spam14d / s.delivered14d > 0.2)
    return {
      ...base,
      planToday,
      stage: "needs_attention",
      label: "Needs attention",
      tone: "warn",
      next: `${s.spam14d} of ${s.delivered14d} warm-up emails landed in spam in two weeks. Fix any failing domain checks and send fewer campaign emails from it until this drops.`,
    };
  if (p.ready) return { ...base, planToday, stage: "ready", label: "Ready", tone: "good", next: null };
  return { ...base, planToday, stage: "warming", label: "Warming up", tone: "info", next: null };
}

export type MailboxHealthInput = {
  address: string;
  needsSignIn: boolean;
  warmup: WarmupStage;
  /** The sending domain's checks, or null when the domain hasn't been checked. */
  checks: DomainCheck[] | null;
  /** The domain's blocklist results that concern this mailbox: domain lists, and IP lists on its own mail server. */
  blocklists: BlocklistResult[] | null;
};

export type MailboxHealth = {
  blocklist: { status: "listed" | "clear" | "not_checked"; listedOn: BlocklistResult[] };
  /** SPF, DKIM and DMARC, each pass, warn, fail or not checked. */
  auth: { key: "spf" | "dkim" | "dmarc"; status: "pass" | "warn" | "fail" | "not_checked" }[];
  /** The most important next step, with its kind so the page can show the right button. */
  next: { kind: "sign_in" | "blocklist" | "dns" | "check" | "warmup" | "none"; text: string };
};

/** The blocklist results that concern one mailbox: every domain list, and IP lists only for its own mail server. */
export function blocklistsFor(address: string, results: BlocklistResult[]): BlocklistResult[] {
  return results.filter((r) => r.mailbox == null || r.mailbox === address);
}

/** One mailbox's deliverability at a glance, and its next step. */
export function mailboxHealth(m: MailboxHealthInput): MailboxHealth {
  const listedOn = (m.blocklists ?? []).filter((b) => b.result === "listed");
  const blocklist = { status: m.blocklists === null ? ("not_checked" as const) : listedOn.length ? ("listed" as const) : ("clear" as const), listedOn };
  const auth = (["spf", "dkim", "dmarc"] as const).map((key) => ({ key, status: m.checks?.find((c) => c.key === key)?.status ?? ("not_checked" as const) }));
  const failing = auth.filter((a) => a.status === "fail").map((a) => a.key.toUpperCase());
  let next: MailboxHealth["next"];
  if (m.needsSignIn) next = { kind: "sign_in", text: "Sign in to this mailbox again. Nothing sends from it until then." };
  else if (listedOn.length) next = { kind: "blocklist", text: `${listedOn.map((b) => b.name).join(" and ")} ${listedOn.length > 1 ? "list" : "lists"} ${listedOn[0]!.target}. Fix what caused it, then ask for removal.` };
  else if (failing.length) next = { kind: "dns", text: `Fix ${failing.join(" and ")} for ${m.address.split("@")[1] ?? "this domain"}: send the records under Domain checks to whoever manages your domain.` };
  else if (m.checks === null) next = { kind: "check", text: "Run the domain checks to see SPF, DKIM, DMARC and blocklists." };
  else if (m.warmup.next && m.warmup.stage !== "unavailable") next = { kind: "warmup", text: m.warmup.next };
  else next = { kind: "none", text: "Nothing to do." };
  return { blocklist, auth, next };
}
