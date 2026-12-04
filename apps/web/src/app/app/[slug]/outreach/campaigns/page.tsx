import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ButtonLink, Card, EmptyState, Pill } from "@/components/ui";
import { IconMail } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { CampaignRowActions, CampaignSearch, NewCampaignForm, PauseAllSwitch } from "./list-controls";
import { campaignStatus, day, fmt, pct } from "./status";

export const metadata: Metadata = { title: "Campaigns" };

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string; archived?: string; page?: string }> };

/** Campaigns per page. */
const PAGE = 50;

export default function Campaigns(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton header={false} label="Loading your campaigns" />}>
      <Content {...props} />
    </Suspense>
  );
}

type Row = { id: string; name: string; status: string; engine: string; paused_at: string | null; archived_at: string | null; created_at: string };
type Numbers = { id: string; sent: number; replies: number; positive: number; people: number; bounced: number };

async function Content({ params, searchParams }: Props) {
  const { slug } = await params;
  const sp = await searchParams;
  const q = (sp.q ?? "").trim().slice(0, 100);
  const showArchived = sp.archived === "1";
  const page = Math.max(1, Math.min(10_000, Number.parseInt(sp.page ?? "1", 10) || 1));
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const results = await Promise.all([
    (() => {
      let list = supabase.from("outreach_batches").select("id, name, status, engine, paused_at, archived_at, created_at", { count: "exact" }).eq("workspace_id", ws.id);
      if (!showArchived) list = list.is("archived_at", null);
      if (q) list = list.ilike("name", `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      return list.order("created_at", { ascending: false }).range((page - 1) * PAGE, page * PAGE - 1);
    })(),
    supabase.from("outreach_batches").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).not("archived_at", "is", null),
    supabase.rpc("outreach_overview", { ws: ws.id }),
    supabase.from("outreach_mailboxes").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id),
    supabase.from("outreach_settings").select("paused").eq("workspace_id", ws.id).maybeSingle(),
  ]);
  // A failed read goes to the error page, never to an empty state.
  for (const r of results) if (r && typeof r === "object" && "error" in r && r.error) throw new Error("Couldn't load this page. Try again.");
  const [{ data: rows, count: total }, { count: archivedCount }, { data: overview }, { count: mailboxes }, { data: settings }] = results;
  const campaigns = (rows ?? []) as Row[];
  const numbers = new Map((((overview as { campaigns?: Numbers[] } | null)?.campaigns ?? []) as Numbers[]).map((n) => [n.id, n]));
  const canEdit = ws.role !== "viewer";
  const base = `/app/${slug}/outreach`;
  const shown = total ?? campaigns.length;
  const pages = Math.max(1, Math.ceil(shown / PAGE));
  const link = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams();
    for (const [k, v] of Object.entries({ q: q || null, archived: showArchived ? "1" : null, page: page > 1 ? String(page) : null, ...patch })) if (v) next.set(k, v);
    return `${base}/campaigns${next.size ? `?${next}` : ""}`;
  };
  const filtering = Boolean(q) || showArchived;

  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-4 p-4 sm:p-6">
      {!mailboxes ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-card bg-amber-soft px-4 py-3 text-ui text-amber">
          <span>Connect a Gmail or Outlook mailbox to send from. Campaigns go out only from your own mailboxes.</span>
          <ButtonLink href={`${base}/mailboxes`} variant="secondary" size="sm">
            Connect a mailbox
          </ButtonLink>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-body font-semibold">
            {fmt(shown)} {shown === 1 ? "campaign" : "campaigns"}
          </h2>
          {campaigns.length || filtering ? <CampaignSearch initial={q} /> : null}
          {archivedCount ? (
            <Link href={link({ archived: showArchived ? null : "1", page: null })} className="text-ui text-fg-2 hover:text-fg hover:underline">
              {showArchived ? "Hide archived" : `Show archived (${fmt(archivedCount)})`}
            </Link>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {ws.role === "owner" ? <PauseAllSwitch slug={slug} paused={settings?.paused === true} /> : null}
          {canEdit && campaigns.length ? <NewCampaignForm slug={slug} primary /> : null}
        </div>
      </div>

      {!campaigns.length && filtering ? (
        <Card>
          <EmptyState icon={<IconMail width={18} height={18} />} title="No campaigns match" body={q ? `Nothing called "${q}".` : "Nothing here."} />
        </Card>
      ) : !campaigns.length ? (
        <Card>
          <EmptyState
            icon={<IconMail width={18} height={18} />}
            title="Start your first campaign"
            body="Write a short sequence, pick who gets it, and send it for your approval. climbOS sends it slowly from your own mailbox."
            action={canEdit ? <NewCampaignForm slug={slug} primary /> : undefined}
          />
        </Card>
      ) : (
        <Card className="overflow-hidden">
          {/* Wide screens: a table. Phones: stacked rows. */}
          <table className="hidden w-full text-ui md:table">
            <thead className="bg-surface-2 text-left text-xs text-fg-2">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">Campaign</th>
                <th scope="col" className="px-4 py-2.5 font-medium">Status</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">People</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">Sent</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">Replies</th>
                <th scope="col" className="hidden px-4 py-2.5 text-right font-medium lg:table-cell">Interested</th>
                <th scope="col" className="hidden px-4 py-2.5 font-medium xl:table-cell">Created</th>
                <th scope="col" className="w-12 px-2 py-2.5"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="tnum">
              {campaigns.map((c) => {
                const n = numbers.get(c.id);
                const s = campaignStatus(c.status, c.paused_at);
                return (
                  <tr key={c.id} data-context-row="" className="h-11 border-t border-line hover:bg-hover">
                    <td className="px-4 py-2">
                      <Link href={`${base}/campaigns/${c.id}`} className="font-medium hover:underline">
                        {c.name}
                      </Link>
                    </td>
                    <td className="px-4 py-2">
                      <Pill tone={c.archived_at ? "neutral" : s.tone}>{c.archived_at ? "Archived" : s.label}</Pill>
                    </td>
                    <td className="px-4 py-2 text-right">{fmt(n?.people)}</td>
                    <td className="px-4 py-2 text-right">{fmt(n?.sent)}</td>
                    <td className="px-4 py-2 text-right">
                      {fmt(n?.replies)}
                      {n?.sent ? <span className="ml-1 text-xs text-fg-2">{pct(n.replies, n.people)}</span> : null}
                    </td>
                    <td className="hidden px-4 py-2 text-right lg:table-cell">{fmt(n?.positive)}</td>
                    <td className="hidden px-4 py-2 text-fg-2 xl:table-cell">{day(c.created_at)}</td>
                    <td className="px-2 py-1 text-right">
                      <CampaignRowActions slug={slug} id={c.id} name={c.name} status={c.status} archived={Boolean(c.archived_at)} canEdit={canEdit} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <ul className="divide-y divide-line md:hidden">
            {campaigns.map((c) => {
              const n = numbers.get(c.id);
              const s = campaignStatus(c.status, c.paused_at);
              return (
                <li key={c.id} data-context-row="" className="flex items-center gap-1 pr-2">
                  <Link href={`${base}/campaigns/${c.id}`} className="flex min-h-11 min-w-0 flex-1 flex-col gap-1 px-4 py-3 hover:bg-hover">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-ui font-medium">{c.name}</span>
                      <Pill tone={c.archived_at ? "neutral" : s.tone}>{c.archived_at ? "Archived" : s.label}</Pill>
                    </span>
                    <span className="tnum text-xs text-fg-2">
                      {fmt(n?.people)} people, {fmt(n?.sent)} sent, {fmt(n?.replies)} replies
                    </span>
                  </Link>
                  <CampaignRowActions slug={slug} id={c.id} name={c.name} status={c.status} archived={Boolean(c.archived_at)} canEdit={canEdit} />
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {pages > 1 ? (
        <nav aria-label="Pages" className="flex items-center justify-between gap-3 text-ui">
          <span className="tnum text-fg-2">
            {fmt((page - 1) * PAGE + 1)}–{fmt(Math.min(page * PAGE, shown))} of {fmt(shown)}
          </span>
          <span className="flex gap-2">
            {page > 1 ? (
              <ButtonLink href={link({ page: page > 2 ? String(page - 1) : null })} variant="secondary" size="sm">
                Previous
              </ButtonLink>
            ) : null}
            {page < pages ? (
              <ButtonLink href={link({ page: String(page + 1) })} variant="secondary" size="sm">
                Next
              </ButtonLink>
            ) : null}
          </span>
        </nav>
      ) : null}
    </div>
  );
}
