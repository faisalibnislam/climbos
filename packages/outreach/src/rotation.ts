// Which mailbox sends next, to whom, and fairness across workspaces.
//
// Adapted from Warmbly's sending engine (Apache-2.0,
// https://github.com/warmbly/warmbly; internal/scheduler/campaign_sender.go,
// send_plan.go, helpers.go; ported to TypeScript and changed for climbOS):
// a lead's first email picks a mailbox, every follow-up goes from that same
// mailbox, and ESP matching ("prefer": Gmail to Gmail, Outlook to Outlook,
// falling back to any mailbox). climbOS runs one job per mailbox, so rotation
// happens from the mailbox's side: a due mailbox takes the best next lead.

export type MailProvider = "gmail" | "outlook";
/** What a recipient's domain is hosted on, from its MX records. */
export type RecipientHost = "google" | "microsoft" | "other" | null;

const HOST_FOR: Record<MailProvider, Exclude<RecipientHost, null>> = { gmail: "google", outlook: "microsoft" };

/** The mail host an MX host name points at. */
export function hostFromMx(mx: readonly string[]): RecipientHost {
  const all = mx.map((m) => m.toLowerCase().replace(/\.$/, ""));
  if (!all.length) return null;
  if (all.some((m) => /(^|\.)(google\.com|googlemail\.com)$/.test(m) || /aspmx\.l\.google\.com$/.test(m))) return "google";
  if (all.some((m) => /(\.mail\.protection\.outlook\.com|\.outlook\.com|\.hotmail\.com)$/.test(m))) return "microsoft";
  return "other";
}

export type LeadCandidate = {
  id: string;
  /** Recipient domain (after the @). */
  domain: string;
  host: RecipientHost;
  /** The campaign's own order (lower first). */
  order: number;
};

/**
 * The next lead for a mailbox: with provider matching on, a lead on the same
 * host comes first (Gmail to Google-hosted, Outlook to Microsoft-hosted), then
 * unknown hosts, then the rest; never the same domain as the last send when
 * another lead is available. Ties keep the campaign's order.
 */
export function pickLead(cands: readonly LeadCandidate[], mailbox: { provider: MailProvider; lastDomain?: string | null }, providerMatching: boolean): LeadCandidate | null {
  if (!cands.length) return null;
  const want = HOST_FOR[mailbox.provider];
  const rank = (c: LeadCandidate) => {
    let r = 0;
    if (providerMatching) r += c.host === want ? 0 : c.host === null || c.host === "other" ? 1 : 2;
    if (mailbox.lastDomain && c.domain === mailbox.lastDomain) r += 0.5;
    return r;
  };
  return [...cands].sort((a, b) => rank(a) - rank(b) || a.order - b.order)[0] ?? null;
}

export type CampaignTurn = { id: string; lastSentAt: number | null; remainingToday: number; approvedAt: number };

/** Round robin across a mailbox's campaigns: the least recently served one with room today. */
export function pickCampaign(turns: readonly CampaignTurn[]): CampaignTurn | null {
  return (
    [...turns]
      .filter((t) => t.remainingToday > 0)
      .sort((a, b) => (a.lastSentAt ?? -Infinity) - (b.lastSentAt ?? -Infinity) || a.approvedAt - b.approvedAt)[0] ?? null
  );
}

export type DueMailbox = { mailboxId: string; workspaceId: string; dueAt: number };

/**
 * Fair order for one scheduler tick: one mailbox from each workspace in turn
 * (oldest due first within a workspace, workspaces by their oldest due
 * mailbox), so a workspace with 100 mailboxes can't starve one with two.
 */
export function fairOrder(due: readonly DueMailbox[], limit: number): DueMailbox[] {
  const byWs = new Map<string, DueMailbox[]>();
  for (const d of [...due].sort((a, b) => a.dueAt - b.dueAt)) {
    const list = byWs.get(d.workspaceId) ?? [];
    list.push(d);
    byWs.set(d.workspaceId, list);
  }
  const queues = [...byWs.values()].sort((a, b) => a[0]!.dueAt - b[0]!.dueAt);
  const out: DueMailbox[] = [];
  while (out.length < limit && queues.some((q) => q.length)) {
    for (const q of queues) {
      const next = q.shift();
      if (next) out.push(next);
      if (out.length >= limit) break;
    }
  }
  return out;
}

export type CapInput = {
  dailyLimit: number;
  platformMax: number;
  /** Health band from health.ts; "watch" sends 70%, "throttled" 50%, "blocked" nothing (Warmbly's dampening). */
  band?: "healthy" | "watch" | "throttled" | "blocked";
  /** The warm-up graduation ceiling while a mailbox is still warming up, if any. */
  warmupCeiling?: number | null;
};

/** Cold emails a mailbox may send today. */
export function mailboxCap(c: CapInput): number {
  let cap = Math.min(c.dailyLimit, c.platformMax);
  if (c.warmupCeiling !== undefined && c.warmupCeiling !== null) cap = Math.min(cap, c.warmupCeiling);
  if (c.band === "watch") cap = Math.floor(cap * 0.7);
  if (c.band === "throttled") cap = Math.floor(cap * 0.5);
  if (c.band === "blocked") cap = 0;
  return Math.max(0, cap);
}

/** Gmail's own daily ceiling for one account (all mail, not just climbOS's), with room for the owner's own email. */
export const PROVIDER_DAILY_CEILING: Record<MailProvider, number> = { gmail: 2000, outlook: 10000 };
/** climbOS keeps all its sending from one mailbox (cold, follow-ups, replies, warm-up) under this share of the provider's ceiling. */
export const PROVIDER_SHARE = 0.1;

/** Everything climbOS may send from one mailbox in a day, whatever the settings say. */
export function providerBudget(provider: MailProvider): number {
  return Math.floor(PROVIDER_DAILY_CEILING[provider] * PROVIDER_SHARE);
}
