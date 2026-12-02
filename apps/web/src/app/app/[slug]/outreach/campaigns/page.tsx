import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ButtonLink, Card, ContextOnlyMenu, EmptyState, MenuLink, MenuSeparator, Pill } from "@/components/ui";
import { IconMail } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { NewCampaignForm, PauseAllSwitch } from "./list-controls";
import { campaignStatus, day, fmt, pct } from "./status";

export const metadata: Metadata = { title: "Campaigns" };

type Props = { params: Promise<{ slug: string }> };

export default function Campaigns(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton header={false} label="Loading your campaigns" />}>
      <Content {...props} />
    </Suspense>
  );
}

type Row = { id: string; name: string; status: string; engine: string; paused_at: string | null; created_at: string };
type Numbers = { id: string; sent: number; replies: number; positive: number; people: number; bounced: number };

async function Content({ params }: Props) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const results = await Promise.all([
    supabase.from("outreach_batches").select("id, name, status, engine, paused_at, created_at").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(200),
    supabase.rpc("outreach_overview", { ws: ws.id }),
    supabase.from("outreach_mailboxes").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id),
    supabase.from("outreach_settings").select("paused").eq("workspace_id", ws.id).maybeSingle(),
  ]);
  // A failed read goes to the error page, never to an empty state.
  for (const r of results) if (r && typeof r === "object" && "error" in r && r.error) throw new Error("Couldn't load this page. Try again.");
  const [{ data: rows }, { data: overview }, { count: mailboxes }, { data: settings }] = results;
  const campaigns = (rows ?? []) as Row[];
  const numbers = new Map((((overview as { campaigns?: Numbers[] } | null)?.campaigns ?? []) as Numbers[]).map((n) => [n.id, n]));
  const canEdit = ws.role !== "viewer";
  const base = `/app/${slug}/outreach`;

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
        <h2 className="text-body font-semibold">
          {campaigns.length} {campaigns.length === 1 ? "campaign" : "campaigns"}
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          {ws.role === "owner" ? <PauseAllSwitch slug={slug} paused={settings?.paused === true} /> : null}
          {canEdit && campaigns.length ? <NewCampaignForm slug={slug} primary /> : null}
        </div>
      </div>

      {!campaigns.length ? (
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
              </tr>
            </thead>
            <tbody className="tnum">
              {campaigns.map((c) => {
                const n = numbers.get(c.id);
                const s = campaignStatus(c.status, c.paused_at);
                return (
                  <tr key={c.id} data-context-row="" className="h-11 border-t border-line hover:bg-hover">
                    <td className="px-4 py-2">
                      <CampaignRowMenu href={`${base}/campaigns/${c.id}`} name={c.name} />
                      <Link href={`${base}/campaigns/${c.id}`} className="font-medium hover:underline">
                        {c.name}
                      </Link>
                    </td>
                    <td className="px-4 py-2">
                      <Pill tone={s.tone}>{s.label}</Pill>
                    </td>
                    <td className="px-4 py-2 text-right">{fmt(n?.people)}</td>
                    <td className="px-4 py-2 text-right">{fmt(n?.sent)}</td>
                    <td className="px-4 py-2 text-right">
                      {fmt(n?.replies)}
                      {n?.sent ? <span className="ml-1 text-xs text-fg-2">{pct(n.replies, n.people)}</span> : null}
                    </td>
                    <td className="hidden px-4 py-2 text-right lg:table-cell">{fmt(n?.positive)}</td>
                    <td className="hidden px-4 py-2 text-fg-2 xl:table-cell">{day(c.created_at)}</td>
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
                <li key={c.id} data-context-row="">
                  <CampaignRowMenu href={`${base}/campaigns/${c.id}`} name={c.name} />
                  <Link href={`${base}/campaigns/${c.id}`} className="flex min-h-11 flex-col gap-1 px-4 py-3 hover:bg-hover">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-ui font-medium">{c.name}</span>
                      <Pill tone={s.tone}>{s.label}</Pill>
                    </span>
                    <span className="tnum text-xs text-fg-2">
                      {fmt(n?.people)} people, {fmt(n?.sent)} sent, {fmt(n?.replies)} replies
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}

/** The Mac app's right-click on a campaign row: Open, or straight to one of its tabs. */
function CampaignRowMenu({ href, name }: { href: string; name: string }) {
  return (
    <ContextOnlyMenu kind="row" label={`Actions for ${name}`}>
      <MenuLink href={href}>Open</MenuLink>
      <MenuSeparator />
      <MenuLink href={`${href}/sequence`}>Sequence</MenuLink>
      <MenuLink href={`${href}/people`}>People</MenuLink>
      <MenuLink href={`${href}/schedule`}>Schedule</MenuLink>
      <MenuLink href={`${href}/settings`}>Settings</MenuLink>
    </ContextOnlyMenu>
  );
}
