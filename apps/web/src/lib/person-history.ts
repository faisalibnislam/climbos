// A person's history for their page: emails sent to them, their replies, notes, enrichment, consent and status
// changes, newest first. The reads are separate functions so each source can change on its own; buildPersonTimeline
// (pure, tested) merges them and drops lines two sources both logged.
//
// REPLIES HOOK: personReplies() is the one place the page reads a person's replies. Today they are the inbound
// rows of public.outreach_messages (direction 'in': replies and auto-replies, from the Unibox sync) plus the
// excerpt the older engine kept on outreach_items. When outreach records replies somewhere else, change only
// personReplies (keep its PersonReply shape) and the timeline, the counts and the tests follow.

import type { createClient } from "@/lib/supabase/server";
import { TASK_COLUMNS, toInteraction, type Interaction, type TaskRow } from "@/lib/tasks";

type Db = Awaited<ReturnType<typeof createClient>>;
type DbError = { message?: string } | null;

export type PersonReply = {
  /** A stable key: the message id, or "item:<id>" for the older engine's excerpt. */
  id: string;
  at: string;
  /** auto_reply: out of office and the like. */
  kind: "reply" | "auto_reply";
  subject: string | null;
  text: string | null;
  from: string | null;
  threadId: string | null;
  itemId: string | null;
  batchId: string | null;
};

export type SentEmail = {
  id: string;
  at: string;
  subject: string | null;
  status: "queued" | "sending" | "sent" | "unknown" | "failed";
  kind: string;
  step: number | null;
  to: string | null;
  openedAt: string | null;
  clickedAt: string | null;
  bounced: boolean;
  threadId: string | null;
  itemId: string | null;
  batchId: string | null;
};

export type ActivityRow = { id: number; kind: string; title: string; details: Record<string, unknown> | null; actor_id: string | null; created_at: string; edited_at?: string | null };
export type EnrichmentRow = { id: number; source: string; ok: boolean; fields: string[]; confidence: number | null; note: string | null; error: string | null; created_at: string };
export type ConsentRow = { id: string; channel: string; purpose: string; basis: string; granted: boolean; source: string; recorded_by: string | null; created_at: string };

export type TimelineEntry =
  | { type: "note"; key: string; at: string; id: number; text: string; who: string | null; editedAt: string | null }
  | { type: "sent"; key: string; at: string; email: SentEmail }
  | { type: "reply"; key: string; at: string; reply: PersonReply }
  | { type: "enrichment"; key: string; at: string; row: EnrichmentRow }
  | { type: "consent"; key: string; at: string; row: ConsentRow }
  | { type: "activity"; key: string; at: string; kind: string; text: string; who: string | null; excerpt: string | null }
  | { type: "interaction"; key: string; at: string; item: Interaction }
  | { type: "task"; key: string; at: string; task: TaskRow };

const check = <T>(res: { data: T[] | null; error: DbError }, what: string): T[] => {
  if (res.error) throw new Error(`Couldn't load ${what}.`, { cause: res.error });
  return res.data ?? [];
};

/** The replies hook (see the top of this file): a person's replies, newest first. */
export async function personReplies(db: Db, workspaceId: string, contactId: string | string[], limit = 50): Promise<PersonReply[]> {
  const ids = typeof contactId === "string" ? [contactId] : contactId;
  if (!ids.length) return [];
  const [msgs, items] = await Promise.all([
    db
      .from("outreach_messages")
      .select("id, kind, subject, snippet, body_text, from_address, thread_id, item_id, batch_id, created_at")
      .eq("workspace_id", workspaceId)
      .in("contact_id", ids)
      .eq("direction", "in")
      .in("kind", ["reply", "auto_reply"])
      .order("created_at", { ascending: false })
      .limit(limit),
    db.from("outreach_items").select("id, batch_id, replied_at, reply_excerpt").eq("workspace_id", workspaceId).in("contact_id", ids).not("replied_at", "is", null).limit(limit),
  ]);
  type Msg = { id: string; kind: string; subject: string | null; snippet: string | null; body_text: string | null; from_address: string | null; thread_id: string | null; item_id: string | null; batch_id: string | null; created_at: string };
  type Item = { id: string; batch_id: string; replied_at: string; reply_excerpt: string | null };
  const fromMessages = check<Msg>(msgs, "the person's replies").map(
    (m): PersonReply => ({ id: m.id, at: m.created_at, kind: m.kind === "auto_reply" ? "auto_reply" : "reply", subject: m.subject, text: m.body_text ?? m.snippet, from: m.from_address, threadId: m.thread_id, itemId: m.item_id, batchId: m.batch_id }),
  );
  const seen = new Set(fromMessages.map((r) => r.itemId).filter(Boolean));
  // Replies the older engine only noted on the campaign row (no message stored).
  const fromItems = check<Item>(items, "the person's replies")
    .filter((i) => !seen.has(i.id))
    .map((i): PersonReply => ({ id: `item:${i.id}`, at: i.replied_at, kind: "reply", subject: null, text: i.reply_excerpt, from: null, threadId: null, itemId: i.id, batchId: i.batch_id }));
  return [...fromMessages, ...fromItems].sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

/** Emails climbOS sent (or tried to send) to the person (or people), newest first. */
export async function personSentEmails(db: Db, workspaceId: string, contactId: string | string[], limit = 50): Promise<SentEmail[]> {
  const ids = typeof contactId === "string" ? [contactId] : contactId;
  if (!ids.length) return [];
  type Msg = { id: string; kind: string; step: number | null; status: SentEmail["status"]; subject: string | null; to_address: string | null; opened_at: string | null; clicked_at: string | null; bounce: unknown; thread_id: string | null; item_id: string | null; batch_id: string | null; created_at: string };
  const rows = check<Msg>(
    await db
      .from("outreach_messages")
      .select("id, kind, step, status, subject, to_address, opened_at, clicked_at, bounce, thread_id, item_id, batch_id, created_at")
      .eq("workspace_id", workspaceId)
      .in("contact_id", ids)
      .eq("direction", "out")
      .neq("kind", "placement")
      .order("created_at", { ascending: false })
      .limit(limit),
    "the emails sent",
  );
  return rows.map((m) => ({ id: m.id, at: m.created_at, subject: m.subject, status: m.status, kind: m.kind, step: m.step, to: m.to_address, openedAt: m.opened_at, clickedAt: m.clicked_at, bounced: !!m.bounce, threadId: m.thread_id, itemId: m.item_id, batchId: m.batch_id }));
}

export const ACTIVITY_COLUMNS = "id, kind, title, details, actor_id, created_at, edited_at";

/** The person's tasks (open and done), newest first. */
export async function personTasks(db: Db, workspaceId: string, contactId: string): Promise<TaskRow[]> {
  const res = await db.from("tasks").select(TASK_COLUMNS).eq("workspace_id", workspaceId).eq("contact_id", contactId).order("created_at", { ascending: false }).limit(50);
  return check<TaskRow>(res as unknown as { data: TaskRow[] | null; error: DbError }, "the person's tasks");
}

export async function loadPersonHistory(db: Db, workspaceId: string, contactId: string, tasksIn: TaskRow[] | Promise<TaskRow[]> = []) {
  const [activities, attended, enrichment, consents, sent, replies, tasks] = await Promise.all([
    db.from("activities").select(ACTIVITY_COLUMNS).eq("workspace_id", workspaceId).eq("contact_id", contactId).order("created_at", { ascending: false }).limit(100),
    // Calls and meetings they were at, logged on someone else or on the company.
    db.from("activities").select(ACTIVITY_COLUMNS).eq("workspace_id", workspaceId).in("kind", ["call", "meeting"]).contains("details", { attendees: [contactId] }).order("created_at", { ascending: false }).limit(50),
    db.from("enrichment_log").select("id, source, ok, fields, confidence, note, error, created_at").eq("workspace_id", workspaceId).eq("contact_id", contactId).order("created_at", { ascending: false }).limit(50),
    db.from("contact_consents").select("id, channel, purpose, basis, granted, source, recorded_by, created_at").eq("workspace_id", workspaceId).eq("contact_id", contactId).order("created_at", { ascending: false }).limit(30),
    personSentEmails(db, workspaceId, contactId),
    personReplies(db, workspaceId, contactId),
    tasksIn,
  ]);
  const own = check<ActivityRow>(activities, "the person's activity");
  const ids = new Set(own.map((a) => a.id));
  return buildPersonTimeline({
    activities: [...own, ...check<ActivityRow>(attended, "the person's calls and meetings").filter((a) => !ids.has(a.id))],
    tasks,
    enrichment: check<EnrichmentRow>(enrichment, "the person's enrichment history"),
    consents: check<ConsentRow>(consents, "the person's consent history"),
    sent,
    replies,
  });
}

// Activity kinds another source already shows (with more detail): a campaign send is its outreach message, a reply
// is its inbound message. Kept when that message isn't there (older engine, or erased messages).
export const SENT_KINDS = new Set(["outreach.emailed"]);
export const REPLY_KINDS = new Set(["outreach.replied"]);

/** Merges a person's history, newest first, without the same event twice. */
export function buildPersonTimeline(p: { activities: ActivityRow[]; enrichment: EnrichmentRow[]; consents: ConsentRow[]; sent: SentEmail[]; replies: PersonReply[]; tasks?: TaskRow[] }): TimelineEntry[] {
  const sentItems = new Set(p.sent.map((s) => s.itemId).filter(Boolean));
  const replyItems = new Set(p.replies.map((r) => r.itemId).filter(Boolean));
  const tasks = p.tasks ?? [];
  const taskIds = new Set(tasks.map((t) => t.id));
  const out: TimelineEntry[] = [];
  for (const a of p.activities) {
    const item = typeof a.details?.item_id === "string" ? a.details.item_id : null;
    if (SENT_KINDS.has(a.kind) && item && sentItems.has(item)) continue;
    if (REPLY_KINDS.has(a.kind) && item && replyItems.has(item)) continue;
    // The older "Outreach task: …" lines: the task itself shows.
    if (a.kind === "task" && typeof a.details?.task_id === "string" && taskIds.has(a.details.task_id)) continue;
    const logged = toInteraction(a);
    if (logged) {
      out.push({ type: "interaction", key: `i${a.id}`, at: a.created_at, item: logged });
      continue;
    }
    if (a.kind === "note") {
      out.push({ type: "note", key: `n${a.id}`, at: a.created_at, id: a.id, text: a.title, who: a.actor_id, editedAt: a.edited_at ?? null });
    } else {
      const excerpt = typeof a.details?.excerpt === "string" ? a.details.excerpt : null;
      out.push({ type: "activity", key: `a${a.id}`, at: a.created_at, kind: a.kind, text: activityText(a), who: a.actor_id, excerpt });
    }
  }
  for (const s of p.sent) out.push({ type: "sent", key: `s${s.id}`, at: s.at, email: s });
  for (const r of p.replies) out.push({ type: "reply", key: `r${r.id}`, at: r.at, reply: r });
  for (const e of p.enrichment) out.push({ type: "enrichment", key: `e${e.id}`, at: e.created_at, row: e });
  for (const c of p.consents) out.push({ type: "consent", key: `c${c.id}`, at: c.created_at, row: c });
  // A task sits where it was made (done ones where they were done).
  for (const t of tasks) out.push({ type: "task", key: `t${t.id}`, at: t.status === "done" && t.done_at ? t.done_at : t.created_at, task: t });
  return out.sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key));
}

const FIELD_WORD: Record<string, string> = {
  full_name: "name",
  role: "job title",
  email: "email",
  other_emails: "other emails",
  phone: "phone",
  other_phones: "other phones",
  linkedin_url: "LinkedIn",
  company_id: "company",
  location: "location",
  notes: "notes",
};

function activityText(a: ActivityRow): string {
  if (a.kind === "person.edited") {
    const fields = Array.isArray(a.details?.fields) ? (a.details.fields as string[]).map((f) => FIELD_WORD[f] ?? f) : [];
    return fields.length ? `Changed ${listWords(fields)}` : "Edited by hand";
  }
  return a.title;
}

export function listWords(words: string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}
