import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { decideApproval, remindApprovers } from "@/app/actions";
import { ApprovalCard } from "@/components/ui/approval-card";
import { ButtonLink, EmptyState, PageBody, PageHeader, PageSkeleton, Section, SegmentedLinks } from "@/components/ui";
import { IconCheck, IconInbox } from "@/components/icons";
import { DECIDED_COLUMNS, loadApprovalCards, PENDING_COLUMNS, type ApprovalRow } from "@/lib/approvals";
import { myTimeZone } from "@/lib/me";
import { mustCount, mustRows } from "@/lib/must";
import { createClient, currentUser } from "@/lib/supabase/server";
import type { Person } from "@/lib/user-settings";
import { workspaceBySlug } from "@/lib/workspaces";
import { OutreachPeople } from "./outreach-people";

export const metadata: Metadata = { title: "Approvals" };

type Search = Promise<Record<string, string | string[] | undefined>>;

export default function Approvals({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={3} title="Approvals" label="Loading what's waiting for approval" />}>
      <ApprovalsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

/** Waiting cards carry full previews, so a page holds fewer of them than the decided list. */
const PAGE = { waiting: 20, done: 50 } as const;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Groups in a steady order, so the same kind of work sits together. */
const GROUPS: { label: string; one: string; many: string }[] = [
  { label: "Outreach", one: "outreach email", many: "outreach emails" },
  { label: "Journey", one: "journey", many: "journeys" },
  { label: "Post", one: "post", many: "posts" },
  { label: "Page", one: "page", many: "pages" },
  { label: "Ads", one: "ad change", many: "ad changes" },
  { label: "Experiment", one: "experiment", many: "experiments" },
  { label: "Change", one: "other change", many: "other changes" },
];
const groupIndex = (label: string) => {
  const i = GROUPS.findIndex((g) => g.label === label);
  return i < 0 ? GROUPS.length : i;
};
const groupTitle = (label: string, n: number) => {
  const g = GROUPS[groupIndex(label)] ?? GROUPS[GROUPS.length - 1]!;
  return `${n} ${n === 1 ? g.one : g.many}`;
};

async function ApprovalsContent({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Search }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const view = one(sp.view) === "done" ? "done" : "waiting";
  const page = Math.max(1, Math.min(1000, Number.parseInt(one(sp.page), 10) || 1));
  const size = PAGE[view];
  const from = (page - 1) * size;
  const supabase = await createClient();

  // Every waiting approval is reachable (oldest first, in pages), and decided
  // ones load without their payload. Both counts come in the same round.
  const pendingQuery =
    view === "waiting"
      ? supabase.from("approvals").select(PENDING_COLUMNS, { count: "exact" }).eq("workspace_id", ws.id).eq("status", "pending").order("created_at", { ascending: true }).range(from, from + size - 1)
      : supabase.from("approvals").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).eq("status", "pending");
  const decidedQuery =
    view === "done"
      ? supabase.from("approvals").select(DECIDED_COLUMNS, { count: "exact" }).eq("workspace_id", ws.id).neq("status", "pending").order("decided_at", { ascending: false, nullsFirst: false }).range(from, from + size - 1)
      : supabase.from("approvals").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).neq("status", "pending");
  const [pendingRes, decidedRes, tz, membersRes, me] = await Promise.all([pendingQuery, decidedQuery, myTimeZone(), supabase.rpc("workspace_member_profiles", { ws: ws.id }), currentUser()]);
  const waitingCount = mustCount(pendingRes, "the approvals");
  const doneCount = mustCount(decidedRes, "the approvals");
  const rows = mustRows((view === "waiting" ? pendingRes : decidedRes) as { data: unknown[] | null; error: null }, "the approvals") as ApprovalRow[];
  const people = new Map(mustRows(membersRes as { data: (Person & { id: string })[] | null; error: null }, "your team").map((m) => [m.id, m]));
  const { cards, outreach } = await loadApprovalCards(supabase, ws, rows, { tz, people, me: me?.id ?? null });
  // The Owner and Admins approve (workspace role "owner"); Members prepare, edit and ask.
  const canDecide = ws.role === "owner";
  const canEdit = ws.role !== "viewer";
  const total = view === "waiting" ? waitingCount : doneCount;
  const base = `/app/${slug}/approvals`;
  const href = (v: "waiting" | "done", p = 1) => {
    const q = new URLSearchParams();
    if (v === "done") q.set("view", "done");
    if (p > 1) q.set("page", String(p));
    return q.size ? `${base}?${q}` : base;
  };

  const groups = new Map<string, typeof cards>();
  for (const c of cards) groups.set(c.typeLabel, [...(groups.get(c.typeLabel) ?? []), c]);
  const ordered = [...groups.entries()].sort((a, b) => groupIndex(a[0]) - groupIndex(b[0]));

  return (
    <>
      <PageHeader title="Approvals" description="Everything climbOS wants to send, publish or spend waits here for your yes." />
      <PageBody width="form">
        <SegmentedLinks
          aria-label="Show"
          items={[
            { href: href("waiting"), label: waitingCount ? `Waiting (${waitingCount.toLocaleString("en-GB")})` : "Waiting", active: view === "waiting" },
            { href: href("done"), label: "Done", active: view === "done" },
          ]}
        />
        {cards.length === 0 ? (
          <div className="rounded-card border border-line">
            {view === "waiting" ? (
              <EmptyState kind="all-done" icon={<IconCheck />} title="Nothing waiting" body="climbOS will ask here when something is ready to send, publish or spend." />
            ) : (
              <EmptyState kind="no-results" icon={<IconInbox />} title="Nothing decided yet" body="What you and your team approve or reject is kept here." />
            )}
          </div>
        ) : view === "waiting" ? (
          ordered.map(([label, list]) => (
            <Section key={label} title={groupTitle(label, list.length)}>
              <ul className="flex flex-col gap-3">
                {list.map((c) => (
                  <li key={c.id}>
                    <ApprovalCard data={c} canDecide={canDecide} decide={decideApproval} remind={remindApprovers}>
                      {outreach.get(c.id)?.length ? <OutreachPeople slug={slug} people={outreach.get(c.id)!} canEdit={canEdit} /> : null}
                    </ApprovalCard>
                  </li>
                ))}
              </ul>
            </Section>
          ))
        ) : (
          <ul className="flex flex-col gap-2">
            {cards.map((c) => (
              <li key={c.id}>
                <ApprovalCard data={c} canDecide={false} variant="compact" />
              </li>
            ))}
          </ul>
        )}
        {total > size ? (
          <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-2 text-meta text-fg-2">
            <span className="tnum">
              {from + 1}–{Math.min(from + size, total)} of {total.toLocaleString("en-GB")}
            </span>
            <span className="flex gap-2">
              {page > 1 ? (
                <ButtonLink href={href(view, page - 1)} variant="secondary" size="sm">
                  {view === "waiting" ? "Earlier" : "Newer"}
                </ButtonLink>
              ) : null}
              {from + size < total ? (
                <ButtonLink href={href(view, page + 1)} variant="secondary" size="sm">
                  {view === "waiting" ? "Later" : "Older"}
                </ButtonLink>
              ) : null}
            </span>
          </nav>
        ) : null}
      </PageBody>
    </>
  );
}
