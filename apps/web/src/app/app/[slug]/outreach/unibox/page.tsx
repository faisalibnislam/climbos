import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { Unibox, type Counts, type Message, type Thread } from "./unibox";

export const metadata: Metadata = { title: "Unibox · Outreach" };

type Search = { label?: string; campaign?: string; mailbox?: string; thread?: string };
type Props = { params: Promise<{ slug: string }>; searchParams: Promise<Search> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THREAD_COLUMNS: string =
  "id, subject, counterpart, counterpart_name, snippet, label, label_source, unread, last_inbound_at, batch_id, mailbox_id, snoozed_until, remind_at, archived_at, draft_body, draft_source, contact:contacts(company:companies(name))";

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
  const label = typeof sp.label === "string" && /^[a-z0-9_]{1,40}$/.test(sp.label) ? sp.label : null;
  const campaign = sp.campaign && UUID.test(sp.campaign) ? sp.campaign : null;
  const mailbox = sp.mailbox && UUID.test(sp.mailbox) ? sp.mailbox : null;
  const selectedId = sp.thread && UUID.test(sp.thread) ? sp.thread : null;

  // A loose view of the query builder: chaining filters on the full generic type is too deep for TypeScript.
  type Filters = PromiseLike<{ data: unknown; error: unknown }> & {
    gt(c: string, v: string): Filters;
    not(c: string, op: string, v: null): Filters;
    is(c: string, v: null): Filters;
    or(f: string): Filters;
    eq(c: string, v: unknown): Filters;
  };
  let list = supabase.from("outreach_threads").select(THREAD_COLUMNS).eq("workspace_id", ws.id).not("last_inbound_at", "is", null).order("last_inbound_at", { ascending: false }).limit(150) as unknown as Filters;
  if (label === "snoozed") list = list.gt("snoozed_until", now);
  else if (label === "archived") list = list.not("archived_at", "is", null);
  else {
    list = list.is("archived_at", null).or(`snoozed_until.is.null,snoozed_until.lte.${now}`);
    if (label === "unread") list = list.eq("unread", true);
    else if (label) list = list.eq("label", label);
  }
  if (campaign) list = list.eq("batch_id", campaign);
  if (mailbox) list = list.eq("mailbox_id", mailbox);

  const [threads, counts, labels, campaigns, mailboxes, selected, messages] = await Promise.all([
    list,
    supabase.rpc("outreach_unibox_counts", { ws: ws.id }),
    supabase.from("outreach_labels").select("key, name, tone").eq("workspace_id", ws.id).order("name"),
    supabase.from("outreach_batches").select("id, name").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(200),
    supabase.from("outreach_mailboxes").select("id, address, provider, status").eq("workspace_id", ws.id).order("address"),
    selectedId ? supabase.from("outreach_threads").select(THREAD_COLUMNS).eq("workspace_id", ws.id).eq("id", selectedId).maybeSingle() : Promise.resolve({ data: null }),
    selectedId
      ? supabase
          .from("outreach_messages")
          .select("id, direction, kind, status, from_address, from_name, to_address, subject, body_text, snippet, error, created_at, sent_at, received_at")
          .eq("workspace_id", ws.id)
          .eq("thread_id", selectedId)
          .order("created_at")
          .limit(200)
      : Promise.resolve({ data: [] }),
  ]);
  // A failed read goes to the error page, never to an empty state.
  for (const r of [threads, counts, labels, campaigns, mailboxes, selected, messages]) if (r && typeof r === "object" && "error" in r && (r as { error: unknown }).error) throw new Error("Couldn't load this page. Try again.");

  return (
    <Unibox
      slug={ws.slug}
      canEdit={ws.role !== "viewer"}
      // Replies leave climbOS: the Owner and Admins send them; Members write drafts.
      canSend={ws.role === "owner"}
      threads={((threads as { data: unknown }).data ?? []) as Thread[]}
      counts={(counts.data ?? { all: 0, unread: 0, snoozed: 0, labels: {}, campaigns: {}, mailboxes: {} }) as Counts}
      customLabels={(labels.data ?? []) as { key: string; name: string; tone: "good" | "info" | "neutral" | "warn" | "bad" }[]}
      campaigns={(campaigns.data ?? []) as { id: string; name: string }[]}
      mailboxes={(mailboxes.data ?? []) as { id: string; address: string; provider: string; status: string }[]}
      filters={{ label, campaign, mailbox }}
      selected={(selected.data ?? null) as unknown as Thread | null}
      messages={(messages.data ?? []) as Message[]}
      error={null}
    />
  );
}
