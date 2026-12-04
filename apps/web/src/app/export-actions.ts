"use server";

// CSV exports that aren't Leads tables (docs/audit-basics-2026-12.md, item 7): a landing page's form responses
// and an outreach campaign's people. Read with the signed-in person's own client (row-level security decides);
// the window saves the file (components/export-csv-button.tsx).

import { toCsv } from "@climbos/leads/csv";
import { selectAll } from "@/lib/supabase/paginate";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ROWS = 50_000;

export type CsvFile = { name: string; csv: string } | { error: string };

const today = () => new Date().toISOString().slice(0, 10);
const fileSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "export";

/** A landing page's form responses: one column per form field, plus when and the consent given. */
export async function exportFormResponses(slug: string, pageId: string): Promise<CsvFile> {
  const ws = await workspaceBySlug(String(slug).slice(0, 60));
  if (!ws) return { error: "Workspace not found." };
  if (!UUID.test(String(pageId))) return { error: "Page not found." };
  const supabase = await createClient();
  const { data: page } = await supabase.from("landing_pages").select("title").eq("id", pageId).eq("workspace_id", ws.id).maybeSingle();
  if (!page) return { error: "Page not found." };
  type Sub = { id: string; created_at: string; fields: Record<string, unknown> | null; consent: boolean | null; marketing_consent: boolean | null; contact_id: string | null };
  let rows: Sub[];
  try {
    rows = await selectAll<Sub>(
      (from, to) =>
        supabase.from("page_submissions").select("id, created_at, fields, consent, marketing_consent, contact_id").eq("page_id", pageId).eq("workspace_id", ws.id).order("created_at").order("id").range(from, to),
      { max: MAX_ROWS },
    );
  } catch {
    return { error: "We couldn't read the responses. Try again." };
  }
  // Every field any response has, in the order they first appear.
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r.fields ?? {})))].filter((k) => k !== "erased");
  const csv = toCsv(
    ["sent_at", ...keys, "consent", "marketing_consent"],
    rows.map((r) => [r.created_at, ...keys.map((k) => (r.fields ?? {})[k] ?? null), r.consent, r.marketing_consent]),
  );
  return { name: `${ws.slug}-${fileSlug((page as { title: string }).title)}-responses-${today()}.csv`, csv };
}

/** An outreach campaign's people: who, their company, where they are in the sequence and how it went. */
export async function exportCampaignPeople(slug: string, campaignId: string): Promise<CsvFile> {
  const ws = await workspaceBySlug(String(slug).slice(0, 60));
  if (!ws) return { error: "Workspace not found." };
  if (!UUID.test(String(campaignId))) return { error: "Campaign not found." };
  const supabase = await createClient();
  const { data: batch } = await supabase.from("outreach_batches").select("name").eq("id", campaignId).eq("workspace_id", ws.id).maybeSingle();
  if (!batch) return { error: "Campaign not found." };
  type Item = { id: string; email: string; vars: Record<string, string> | null; status: string; outcome: string | null; steps_sent: number | null; mailbox_id: string | null; created_at: string };
  let rows: Item[];
  let boxes: { id: string; address: string }[];
  try {
    [rows, boxes] = await Promise.all([
      selectAll<Item>(
        (from, to) =>
          supabase.from("outreach_items").select("id, email, vars, status, outcome, steps_sent, mailbox_id, created_at").eq("batch_id", campaignId).eq("workspace_id", ws.id).order("created_at").order("id").range(from, to),
        { max: MAX_ROWS },
      ),
      selectAll<{ id: string; address: string }>((from, to) => supabase.from("outreach_mailboxes").select("id, address").eq("workspace_id", ws.id).order("id").range(from, to)),
    ]);
  } catch {
    return { error: "We couldn't read the campaign's people. Try again." };
  }
  const mailbox = new Map(boxes.map((b) => [b.id, b.address]));
  const csv = toCsv(
    ["full_name", "email", "company", "title", "first_line", "status", "outcome", "emails_sent", "mailbox", "added_at"],
    rows.map((i) => [i.vars?.full_name ?? null, i.email, i.vars?.company ?? null, i.vars?.title ?? null, i.vars?.first_line ?? null, i.status, i.outcome, i.steps_sent ?? 0, i.mailbox_id ? (mailbox.get(i.mailbox_id) ?? null) : null, i.created_at]),
  );
  return { name: `${ws.slug}-${fileSlug((batch as { name: string }).name)}-people-${today()}.csv`, csv };
}
