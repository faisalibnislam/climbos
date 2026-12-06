// The conversation around a deal for its timeline (docs/gaps-2026-12.md G30): the emails climbOS sent and the
// replies from the deal's person and the people at its company, plus what was logged on that person or company
// (calls, meetings, notes, outreach events). The deal page reads its own activities by deal_id; this adds the rest.
// loadDealConversation reads, mergeDealConversation (pure, tested) drops what the deal already shows or another
// source already shows.

import type { createClient } from "@/lib/supabase/server";
import { ACTIVITY_COLUMNS, REPLY_KINDS, SENT_KINDS, personReplies, personSentEmails, type ActivityRow, type PersonReply, type SentEmail, type TimelineEntry } from "@/lib/person-history";

type Db = Awaited<ReturnType<typeof createClient>>;

/** Logged on the person or company and worth seeing on the deal. Status changes, edits and enrichment stay on the person. */
const SHOWN = (kind: string) => kind.startsWith("outreach.") || kind === "call" || kind === "meeting" || kind === "note" || kind === "email";

export type DealConversation = {
  /** Activities logged on the deal's person or company, not on the deal. */
  activities: (ActivityRow & { deal_id?: string | null })[];
  /** Emails sent and replies, as the person page shows them. */
  emails: Extract<TimelineEntry, { type: "sent" | "reply" }>[];
};

export function mergeDealConversation(p: { dealActivityIds: Set<number>; activities: (ActivityRow & { deal_id?: string | null })[]; sent: SentEmail[]; replies: PersonReply[] }): DealConversation {
  const sentItems = new Set(p.sent.map((s) => s.itemId).filter(Boolean));
  const replyItems = new Set(p.replies.map((r) => r.itemId).filter(Boolean));
  const seen = new Set<number>();
  const activities = p.activities.filter((a) => {
    if (p.dealActivityIds.has(a.id) || seen.has(a.id) || a.deal_id || !SHOWN(a.kind)) return false;
    seen.add(a.id);
    const item = typeof a.details?.item_id === "string" ? a.details.item_id : null;
    if (item && ((SENT_KINDS.has(a.kind) && sentItems.has(item)) || (REPLY_KINDS.has(a.kind) && replyItems.has(item)))) return false;
    return true;
  });
  const emails: DealConversation["emails"] = [
    ...p.sent.map((s) => ({ type: "sent" as const, key: `s${s.id}`, at: s.at, email: s })),
    ...p.replies.map((r) => ({ type: "reply" as const, key: `r${r.id}`, at: r.at, reply: r })),
  ];
  return { activities, emails };
}

export async function loadDealConversation(db: Db, workspaceId: string, deal: { contactId: string | null; companyId: string | null }, dealActivityIds: Set<number>): Promise<DealConversation> {
  const check = <T>(res: { data: T[] | null; error: { message?: string } | null }, what: string): T[] => {
    if (res.error) throw new Error(`Couldn't load ${what}.`, { cause: res.error });
    return res.data ?? [];
  };
  const colleagues = deal.companyId
    ? check<{ id: string }>(await db.from("contacts").select("id").eq("workspace_id", workspaceId).eq("company_id", deal.companyId).limit(50), "the people at the deal's company").map((c) => c.id)
    : [];
  const ids = [...new Set([...(deal.contactId ? [deal.contactId] : []), ...colleagues])];
  if (!ids.length && !deal.companyId) return { activities: [], emails: [] };
  const columns = `${ACTIVITY_COLUMNS}, deal_id`;
  const none = Promise.resolve({ data: [] as ActivityRow[], error: null });
  const [onPeople, onCompany, sent, replies] = await Promise.all([
    ids.length ? db.from("activities").select(columns).eq("workspace_id", workspaceId).in("contact_id", ids).order("created_at", { ascending: false }).limit(50) : none,
    deal.companyId ? db.from("activities").select(columns).eq("workspace_id", workspaceId).eq("company_id", deal.companyId).order("created_at", { ascending: false }).limit(50) : none,
    personSentEmails(db, workspaceId, ids),
    personReplies(db, workspaceId, ids),
  ]);
  return mergeDealConversation({
    dealActivityIds,
    activities: [...check<ActivityRow>(onPeople as { data: ActivityRow[] | null; error: null }, "the person's activity"), ...check<ActivityRow>(onCompany as { data: ActivityRow[] | null; error: null }, "the company's activity")],
    sent,
    replies,
  });
}
