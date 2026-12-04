import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { createClient, currentUser } from "@/lib/supabase/server";
import { personName, type Person } from "@/lib/user-settings";
import { workspaceBySlug } from "@/lib/workspaces";
import { currencySymbol, workspaceCurrency } from "../../leads/currency";
import { PageSkeleton } from "../../page-header";
import { Unibox, type Attachment, type Counts, type Message, type Thread } from "./unibox";

export const metadata: Metadata = { title: "Unibox · Outreach" };

type Search = { label?: string; view?: string; campaign?: string; mailbox?: string; thread?: string; q?: string };
type Props = { params: Promise<{ slug: string }>; searchParams: Promise<Search> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THREAD_COLUMNS: string =
  "id, subject, counterpart, counterpart_name, snippet, label, label_source, unread, last_inbound_at, last_message_at, draft_at, started_here, batch_id, mailbox_id, snoozed_until, remind_at, archived_at, draft_body, draft_source, contact_id, assignee, contact:contacts(id, full_name, company:companies(id, name))";

export default function UniboxPage(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton header={false} label="Loading replies" />}>
      <Content {...props} />
    </Suspense>
  );
}

async function Content({ params, searchParams }: Props) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const now = new Date().toISOString();
  // "Assigned to me" is ?label=mine (the bell's links say ?view=mine).
  const label = sp.view === "mine" ? "mine" : typeof sp.label === "string" && /^[a-z0-9_]{1,40}$/.test(sp.label) ? sp.label : null;
  const user = await currentUser();
  const campaign = sp.campaign && UUID.test(sp.campaign) ? sp.campaign : null;
  const mailbox = sp.mailbox && UUID.test(sp.mailbox) ? sp.mailbox : null;
  const selectedId = sp.thread && UUID.test(sp.thread) ? sp.thread : null;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";

  // A search narrows the list to the conversations whose sender, subject or messages match.
  let matching: string[] | null = null;
  if (q) {
    const { data, error } = await supabase.rpc("outreach_thread_search", { ws: ws.id, q });
    if (error) throw new Error("Couldn't load this page. Try again.");
    matching = ((data ?? []) as unknown[]).map((r) => (typeof r === "string" ? r : String((r as Record<string, unknown>).outreach_thread_search ?? "")));
  }

  // A loose view of the query builder: chaining filters on the full generic type is too deep for TypeScript.
  type Filters = PromiseLike<{ data: unknown; error: unknown }> & {
    gt(c: string, v: string): Filters;
    not(c: string, op: string, v: null): Filters;
    is(c: string, v: null): Filters;
    or(f: string): Filters;
    eq(c: string, v: unknown): Filters;
    in(c: string, v: string[]): Filters;
    order(c: string, o: { ascending: boolean; nullsFirst?: boolean }): Filters;
    limit(n: number): Filters;
  };
  const sortBy = label === "drafts" ? "draft_at" : label === "sent" ? "last_message_at" : q ? "updated_at" : "last_inbound_at";
  let list = supabase.from("outreach_threads").select(THREAD_COLUMNS).eq("workspace_id", ws.id) as unknown as Filters;
  if (label === "snoozed") list = list.gt("snoozed_until", now);
  else if (label === "archived") list = list.not("archived_at", "is", null);
  else if (label === "drafts") list = list.not("draft_body", "is", null).is("archived_at", null);
  else if (label === "sent") list = list.eq("started_here", true).is("last_inbound_at", null).not("last_message_at", "is", null).is("archived_at", null);
  else {
    // Replies only, unless searching: a search finds new emails and forwards too.
    if (!q) list = list.not("last_inbound_at", "is", null);
    list = list.is("archived_at", null).or(`snoozed_until.is.null,snoozed_until.lte.${now}`);
    if (label === "unread") list = list.eq("unread", true);
    else if (label === "mine") list = list.eq("assignee", user?.id ?? "00000000-0000-0000-0000-000000000000");
    else if (label) list = list.eq("label", label);
  }
  if (campaign) list = list.eq("batch_id", campaign);
  if (mailbox) list = list.eq("mailbox_id", mailbox);
  if (matching) list = list.in("id", matching.length ? matching : ["00000000-0000-0000-0000-000000000000"]);
  list = list.order(sortBy, { ascending: false, nullsFirst: false }).limit(150);

  const [threads, counts, labels, campaigns, mailboxes, selected, messages, drafts, currency, membersRes, mineRes] = await Promise.all([
    list,
    supabase.rpc("outreach_unibox_counts", { ws: ws.id }),
    supabase.from("outreach_labels").select("key, name, tone").eq("workspace_id", ws.id).order("name"),
    supabase.from("outreach_batches").select("id, name").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(200),
    supabase.from("outreach_mailboxes").select("id, address, provider, status, capabilities").eq("workspace_id", ws.id).order("address"),
    selectedId ? supabase.from("outreach_threads").select(THREAD_COLUMNS).eq("workspace_id", ws.id).eq("id", selectedId).maybeSingle() : Promise.resolve({ data: null }),
    selectedId
      ? supabase
          .from("outreach_messages")
          .select("id, direction, kind, status, from_address, from_name, to_address, subject, body_text, snippet, error, created_at, sent_at, received_at, attachments:outreach_attachments(id, file_name, mime, bytes)")
          .eq("workspace_id", ws.id)
          .eq("thread_id", selectedId)
          .order("created_at")
          .limit(200)
      : Promise.resolve({ data: [] }),
    // Files on the open conversation's draft.
    selectedId
      ? supabase.from("outreach_attachments").select("id, file_name, mime, bytes").eq("workspace_id", ws.id).eq("thread_id", selectedId).is("message_id", null).order("created_at")
      : Promise.resolve({ data: [] }),
    workspaceCurrency(supabase, ws.id),
    // For "New task" on a conversation.
    supabase.rpc("workspace_member_profiles", { ws: ws.id }),
    // "Assigned to me": open conversations with replies that are mine.
    user
      ? supabase.from("outreach_threads").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).eq("assignee", user.id).not("last_inbound_at", "is", null).is("archived_at", null)
      : Promise.resolve({ count: 0 }),
  ]);
  const me = user;
  // A failed read goes to the error page, never to an empty state.
  for (const r of [threads, counts, labels, campaigns, mailboxes, selected, messages, drafts]) if (r && typeof r === "object" && "error" in r && (r as { error: unknown }).error) throw new Error("Couldn't load this page. Try again.");

  return (
    <Unibox
      slug={ws.slug}
      canEdit={ws.role !== "viewer"}
      // Replies leave climbOS: the Owner and Admins send them; Members write drafts.
      canSend={ws.role === "owner"}
      threads={((threads as { data: unknown }).data ?? []) as Thread[]}
      counts={{ ...((counts.data ?? { all: 0, unread: 0, snoozed: 0, drafts: 0, sent: 0, labels: {}, campaigns: {}, mailboxes: {} }) as Counts), mine: Number((mineRes as { count?: number | null }).count ?? 0) }}
      customLabels={(labels.data ?? []) as { key: string; name: string; tone: "good" | "info" | "neutral" | "warn" | "bad" }[]}
      campaigns={(campaigns.data ?? []) as { id: string; name: string }[]}
      mailboxes={(mailboxes.data ?? []) as { id: string; address: string; provider: string; status: string; capabilities: string[] }[]}
      filters={{ label, campaign, mailbox, q: q || null }}
      selected={(selected.data ?? null) as unknown as Thread | null}
      messages={(messages.data ?? []) as Message[]}
      draftFiles={(drafts.data ?? []) as Attachment[]}
      currencySymbol={currencySymbol(currency)}
      members={((membersRes.data ?? []) as (Person & { id: string })[]).map((m) => ({ id: m.id, name: personName(m) }))}
      me={me?.id ?? null}
      error={null}
    />
  );
}
