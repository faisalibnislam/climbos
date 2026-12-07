import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ITEM_STATUS_LABEL, outcomeLabel, type OutreachItemStatus, type OutreachVars } from "@climbos/leads/outreach";
import { isPersonalEmail } from "@climbos/leads/clean";
import { Card, EmptyState, Pill } from "@/components/ui";
import { IconUsers } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { SendCheck } from "../../_legacy/send-check";
import { editable, isRunning, loadCampaign, UUID } from "../../campaign-data";
import { ITEM_STATUS_TONE } from "../../status";
import { ExportCsvButton } from "@/components/export-csv-button";
import { formatDate } from "@/lib/format";
import { AddPeopleForm, FirstLinesButton, RemovePersonButton } from "./people-forms";

export const metadata: Metadata = { title: "People" };

type Item = {
  id: string;
  contact_id: string;
  email: string;
  vars: OutreachVars & { first_line?: string };
  status: OutreachItemStatus;
  outcome: string | null;
  steps_sent: number;
  mailbox_id: string | null;
  send_token: string | null;
  held_reason: "company_removed" | "not_a_fit" | null;
  /** Added to a running campaign: waits for an Owner or Admin's approval (gap G7). */
  pending_approval: boolean;
  /** The return date an out-of-office reply gave; the next email waits until the day after (gap G22). */
  away_until: string | null;
};

/** Why a person is skipped for now (20261226501300_campaign_skip_removed.sql); they carry on when it clears. */
const HELD_LABEL: Record<NonNullable<Item["held_reason"]>, string> = { company_removed: "Company removed", not_a_fit: "Not a fit" };

type Props = { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ companies?: string; people?: string; list?: string }> };

export default async function People({ params, searchParams }: Props) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const loaded = await loadCampaign(slug, id);
  if (!loaded) notFound();
  const { ws, campaign: c } = loaded;
  if (c.engine === "legacy") return null;
  const supabase = await createClient();
  const results = await Promise.all([
    supabase
      .from("outreach_items")
      .select("id, contact_id, email, vars, status, outcome, steps_sent, mailbox_id, send_token, held_reason, pending_approval, away_until", { count: "exact" })
      .eq("batch_id", id)
      .eq("workspace_id", ws.id)
      .order("created_at")
      .limit(500),
    supabase.from("lead_lists").select("id, name").eq("workspace_id", ws.id).order("name").limit(200),
    supabase.from("outreach_mailboxes").select("id, address").eq("workspace_id", ws.id),
    // Clicks on tracked links (gap G10), newest first: per person, how many and when last.
    supabase.from("outreach_clicks").select("item_id, url, clicked_at").eq("batch_id", id).eq("workspace_id", ws.id).order("clicked_at", { ascending: false }).limit(2000),
  ]);
  // A failed read goes to the error page, never to an empty state.
  for (const r of results) if (r && typeof r === "object" && "error" in r && r.error) throw new Error("Couldn't load this page. Try again.");
  const [{ data: rows, count }, { data: lists }, { data: boxes }, { data: clickRows }] = results;
  const clicks = new Map<string, { n: number; last: string; url: string }>();
  for (const c of (clickRows ?? []) as { item_id: string | null; url: string; clicked_at: string }[]) {
    if (!c.item_id) continue;
    const had = clicks.get(c.item_id);
    if (had) had.n += 1;
    else clicks.set(c.item_id, { n: 1, last: c.clicked_at, url: c.url });
  }
  const items = (rows ?? []) as Item[];
  const mailbox = new Map(((boxes ?? []) as { id: string; address: string }[]).map((b) => [b.id, b.address]));
  const canEdit = editable(c.status, ws.role);
  const ids = (v?: string) => (v ?? "").split(",").filter((x) => UUID.test(x)).slice(0, 1000);
  const preset = { companies: ids(sp.companies), people: ids(sp.people) };
  const withoutLine = items.filter((i) => !i.vars?.first_line).length;
  const heldCount = items.filter((i) => i.held_reason).length;
  const running = isRunning(c.status);
  // In a running campaign only people still waiting for approval can be taken out.
  const removable = (i: Item) => canEdit && (!running || i.pending_approval);

  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-4 p-4 sm:p-6">
      {canEdit ? (
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex flex-col gap-1">
            <h3 className="text-body font-semibold">Add people</h3>
            <p className="text-xs text-fg-2">Only business contacts with a work email are added. Anyone on your do-not-contact list, at a removed company, or in another campaign in the last 90 days, is left out.</p>
            {running ? <p className="text-xs text-fg-2">This campaign is running: people you add get emails once an Owner or Admin approves them.</p> : null}
          </div>
          <AddPeopleForm slug={slug} batchId={id} lists={(lists ?? []) as { id: string; name: string }[]} preset={preset} defaultList={UUID.test(sp.list ?? "") ? sp.list : undefined} />
        </Card>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-body font-semibold">
            {count ?? items.length} {(count ?? items.length) === 1 ? "person" : "people"}
          </h3>
          {heldCount ? (
            <p className="text-xs text-fg-2">
              {heldCount} skipped while their company is removed. Restore the company and they carry on.
            </p>
          ) : null}
        </div>
        <span className="flex items-center gap-2">
          {canEdit && c.status === "draft" && items.length && withoutLine ? <FirstLinesButton slug={slug} batchId={id} missing={withoutLine} /> : null}
          {items.length ? <ExportCsvButton kind="campaign_people" slug={slug} id={id} what="people" /> : null}
        </span>
      </div>

      <Card className="overflow-hidden">
        {!items.length ? (
          <EmptyState icon={<IconUsers width={18} height={18} />} title="No one yet" body="Add people from one of your lead lists to start." />
        ) : (
          <>
            <table className="hidden w-full text-ui md:table">
              <thead className="bg-surface-2 text-left text-xs text-fg-2">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-medium">Person</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Company</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
                  <th scope="col" className="hidden px-4 py-2.5 font-medium lg:table-cell">Mailbox</th>
                  {canEdit ? <th scope="col" className="px-4 py-2.5"><span className="sr-only">Actions</span></th> : null}
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id} className="h-11 border-t border-line align-top hover:bg-hover">
                    <td className="px-4 py-2">
                      <Link href={`/app/${slug}/leads/contacts/${i.contact_id}`} className="font-medium hover:underline">
                        {i.vars?.full_name || i.email}
                      </Link>
                      <p className="flex flex-wrap items-center gap-1.5 text-xs text-fg-2">
                        {i.email}
                        {isPersonalEmail(i.email) ? <Pill>Personal email</Pill> : null}
                      </p>
                      {i.vars?.first_line ? <p className="mt-0.5 line-clamp-2 max-w-[48ch] text-xs text-fg-2">“{i.vars.first_line}”</p> : null}
                    </td>
                    <td className="px-4 py-2">
                      {i.vars?.company ?? "–"}
                      {i.vars?.title ? <p className="text-xs text-fg-2">{i.vars.title}</p> : null}
                    </td>
                    <td className="px-4 py-2">
                      {i.pending_approval ? (
                        <Pill tone="warn">Waiting for approval</Pill>
                      ) : i.held_reason ? (
                        <Pill tone="neutral">{HELD_LABEL[i.held_reason]}</Pill>
                      ) : (
                        <Pill tone={ITEM_STATUS_TONE[i.status] ?? "neutral"}>{ITEM_STATUS_LABEL[i.status] ?? i.status}</Pill>
                      )}
                      {i.send_token && i.outcome === "check_sent_folder" ? (
                        <SendCheck slug={slug} itemId={i.id} canEdit={ws.role !== "viewer"} />
                      ) : (
                        <p className="text-xs text-fg-2">{i.steps_sent ? `${i.steps_sent} sent` : outcomeLabel(i.outcome) ?? ""}</p>
                      )}
                      {i.away_until && (i.status === "queued" || i.status === "emailed") ? (
                        <p className="text-xs text-fg-2">Away until {formatDate(i.away_until, { timeZone: "UTC" })}</p>
                      ) : null}
                      <ClickLine c={clicks.get(i.id)} />
                    </td>
                    <td className="hidden px-4 py-2 text-xs text-fg-2 lg:table-cell">{i.mailbox_id ? (mailbox.get(i.mailbox_id) ?? "–") : "–"}</td>
                    {canEdit ? <td className="px-4 py-2 text-right">{removable(i) ? <RemovePersonButton slug={slug} itemId={i.id} /> : null}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="divide-y divide-line md:hidden">
              {items.map((i) => (
                <li key={i.id} className="flex min-h-11 items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-ui font-medium">{i.vars?.full_name || i.email}</p>
                    <p className="truncate text-xs text-fg-2">
                      {i.vars?.company ? `${i.vars.company}, ` : ""}
                      {i.email}
                    </p>
                    {isPersonalEmail(i.email) ? (
                      <div className="mt-1">
                        <Pill>Personal email</Pill>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {i.pending_approval ? (
                      <Pill tone="warn">Waiting for approval</Pill>
                    ) : i.held_reason ? (
                      <Pill tone="neutral">{HELD_LABEL[i.held_reason]}</Pill>
                    ) : (
                      <Pill tone={ITEM_STATUS_TONE[i.status] ?? "neutral"}>{ITEM_STATUS_LABEL[i.status] ?? i.status}</Pill>
                    )}
                    {removable(i) ? <RemovePersonButton slug={slug} itemId={i.id} /> : null}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
      {(count ?? 0) > items.length ? <p className="text-xs text-fg-2">Showing the first {items.length}.</p> : null}
    </div>
  );
}

/** "Clicked 3 times, last 5 Dec · acme.com/pricing": a person's clicks on this campaign's tracked links. */
function ClickLine({ c }: { c: { n: number; last: string; url: string } | undefined }) {
  if (!c) return null;
  let where = c.url;
  try {
    const u = new URL(c.url);
    where = `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    // Shown as stored.
  }
  return (
    <p className="max-w-[40ch] truncate text-xs text-fg-2">
      {c.n === 1 ? "Clicked a link" : `Clicked ${c.n} times`}, last {formatDate(c.last)} · {where}
    </p>
  );
}
