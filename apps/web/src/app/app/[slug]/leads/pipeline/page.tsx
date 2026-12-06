import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { EmptyState, PageBody } from "@/components/ui";
import { IconTrend } from "@/components/icons";
import { param, type SearchParams } from "@/lib/leads-filters";
import { must } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { currencySymbol, workspaceCurrency } from "../currency";
import { AddDealDialog } from "./add-deal-form";
import { Board, type BoardDeal, type StageTotal } from "./board";
import { loadStages } from "./stages-data";
import { StagesEditor } from "./stages-editor";
import { buttonClass } from "@/components/ui";
import { LinkMenu } from "../toolbar";
import { MarksProvider } from "@/components/leads/lead-marks";
import { loadMarks } from "@/lib/lead-marks-data";
import { ownerText, readOwner } from "@/lib/lead-marks";

export const metadata: Metadata = { title: "Pipeline" };

/** Cards per column; a column's "Show all" loads the rest. */
const PER_STAGE = 50;
/** Won and lost deals stay on the board this long after they close. */
const CLOSED_DAYS = 90;

export default function Pipeline({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={3} header={false} label="Loading your pipeline" />}>
      <PipelineContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function PipelineContent({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const canEdit = ws.role !== "viewer";
  const stages = await loadStages(supabase, ws.id);
  const expand = stages.some((s) => s.key === param(sp, "stage")) ? param(sp, "stage") : null;
  // The board's cards and its exact counts and values in one round, summed in the database so a
  // column stays right past 1,000 deals (pipeline_board and pipeline_totals, migration 20261201020000).
  // ?owner=: me, none or a teammate (migration 20261226600000).
  const owner = readOwner(sp);
  const [cardsRes, totalsRes, companiesRes, currency, marks] = await Promise.all([
    supabase.rpc("pipeline_board", { ws: ws.id, per_stage: PER_STAGE, closed_days: CLOSED_DAYS, expand, owner_f: owner }),
    supabase.rpc("pipeline_totals", { ws: ws.id, closed_days: CLOSED_DAYS, owner_f: owner }),
    // Only editors add deals, so only they need the company picker.
    canEdit ? supabase.from("companies").select("id, name").eq("workspace_id", ws.id).is("removed_at", null).order("name").limit(500) : Promise.resolve({ data: [], error: null }),
    workspaceCurrency(supabase, ws.id),
    loadMarks(supabase, ws.id),
  ]);
  const cards = must(cardsRes, "deals", []) as (BoardDeal & { company_name: string | null })[];
  const totals = (must(totalsRes, "deal totals", []) as { stage: string; currency: string; deals: number; value_cents: number }[]).map(
    (t): StageTotal => ({ stage: t.stage, currency: t.currency, deals: Number(t.deals), value_cents: Number(t.value_cents) }),
  );
  const companies = (companiesRes.data ?? []) as { id: string; name: string }[];
  const board: BoardDeal[] = cards.map((d) => ({
    id: d.id,
    title: d.title,
    stage: d.stage,
    value_cents: Number(d.value_cents),
    currency: d.currency,
    company: d.company_name ?? null,
    next_step: d.next_step ?? null,
    created_at: d.created_at,
    assignee: d.assignee ?? null,
  }));
  const pipelineBase = `/app/${slug}/leads/pipeline`;
  // "Show all" and "Show fewer" keep the owner filter.
  const base = owner ? `${pipelineBase}?owner=${encodeURIComponent(owner)}` : pipelineBase;
  const ownerHref = (v: string | null) => (v ? `${pipelineBase}?owner=${encodeURIComponent(v)}` : pipelineBase);
  const memberNames = new Map(marks.members.map((m) => [m.id, m.name]));
  const ownerItems = [
    { label: "Anyone", href: ownerHref(null), active: !owner },
    { label: "Me", href: ownerHref("me"), active: owner === "me" },
    { label: "No owner", href: ownerHref("none"), active: owner === "none" },
    ...marks.members.filter((m) => m.id !== marks.me).map((m) => ({ label: m.name, href: ownerHref(m.id), active: owner === m.id })),
  ];
  const ownerMenu = <LinkMenu label={owner ? ownerText(owner, memberNames) : "Owner: anyone"} items={ownerItems} />;
  const symbol = currencySymbol(currency);
  const counts: Record<string, number> = {};
  for (const t of totals) counts[t.stage] = (counts[t.stage] ?? 0) + t.deals;

  return (
    <PageBody>
      <MarksProvider value={{ slug, ...marks }}>
      {board.length || totals.length || owner ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-3">
              {ownerMenu}
              <p className="truncate text-meta text-fg-2">Won and lost deals show for {CLOSED_DAYS} days after they close.</p>
            </div>
            <div className="flex items-center gap-2">
              <Link href={`${pipelineBase}/reports`} className={buttonClass("ghost", "sm")}>
                Reports
              </Link>
              {ws.role === "owner" ? <StagesEditor slug={slug} stages={stages} counts={counts} /> : null}
              {canEdit ? <AddDealDialog slug={slug} companies={companies} symbol={symbol} /> : null}
            </div>
          </div>
          <Board
            slug={slug}
            deals={board}
            totals={totals}
            canEdit={canEdit}
            expanded={expand}
            base={base}
            stages={stages}
          />
        </>
      ) : (
        <div className="rounded-card border border-line">
          <EmptyState
            icon={<IconTrend />}
            title="No deals yet"
            body="Track each deal from first contact to won. Add one here, or open a company and create a deal there."
            action={canEdit ? <AddDealDialog slug={slug} companies={companies} symbol={symbol} primary /> : <Link href={`/app/${slug}/leads/companies`} className="text-ui text-sage hover:underline">See companies</Link>}
          />
        </div>
      )}
      </MarksProvider>
    </PageBody>
  );
}
