import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { DataTable, EmptyState, PageBody, Pill, type Column } from "@/components/ui";
import { IconUsers } from "@/components/icons";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { AddPartnerDialog, StageSelect } from "./add-partner-form";
import { KIND_LABEL, NETWORK_LABEL, STAGE_LABEL, label } from "./labels";

export const metadata: Metadata = { title: "Partners" };

export default function Partners({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} />}>
      <PartnersContent params={params} />
    </Suspense>
  );
}

const stageTone = { prospect: "neutral", contacted: "info", negotiating: "warn", active: "good", paused: "neutral", ended: "neutral" } as const;
const money = (c: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 }).format(c / 100);

type PartnerRow = { id: string; name: string; kind: string; stage: string; channels: { network: string; handle: string }[] | null };
type Totals = { partner_id: string; clicks: number; earned_cents: number; paid_cents: number; balance_cents: number };

async function PartnersContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  // Clicks and money are summed in the database (partner_totals), so they stay right past 1,000 ledger rows.
  const [partnersRes, totalsRes] = await Promise.all([
    supabase.from("partners").select("id, name, kind, stage, channels").eq("workspace_id", ws.id).order("created_at", { ascending: false }),
    supabase.rpc("partner_totals", { ws: ws.id }),
  ]);
  const partners = mustRows(partnersRes, "partners") as PartnerRow[];
  const totals = new Map((must(totalsRes, "partner totals", []) as Totals[]).map((t) => [t.partner_id, t]));
  const canEdit = ws.role !== "viewer";

  const columns: Column<PartnerRow>[] = [
    {
      key: "partner",
      header: "Partner",
      cell: (p) => {
        const ch = p.channels?.[0];
        const sub = [label(KIND_LABEL, p.kind), ch ? `${label(NETWORK_LABEL, ch.network)} ${ch.handle}`.trim() : null].filter(Boolean).join(" · ");
        return (
          <span className="flex min-w-0 flex-col">
            <Link href={`/app/${slug}/partners/${p.id}`} className="font-medium hover:underline">
              {p.name}
            </Link>
            {sub ? <span className="text-meta font-normal text-fg-2">{sub}</span> : null}
          </span>
        );
      },
    },
    {
      key: "stage",
      header: "Stage",
      width: "w-44",
      cell: (p) =>
        canEdit ? <StageSelect slug={slug} id={p.id} name={p.name} stage={p.stage} /> : <Pill tone={stageTone[p.stage as keyof typeof stageTone] ?? "neutral"}>{label(STAGE_LABEL, p.stage)}</Pill>,
    },
    { key: "clicks", header: "Clicks", align: "right", width: "w-28", priority: 2, cell: (p) => Number(totals.get(p.id)?.clicks ?? 0).toLocaleString("en-GB") },
    { key: "earned", header: "Earned", align: "right", width: "w-28", priority: 2, cell: (p) => money(Number(totals.get(p.id)?.earned_cents ?? 0)) },
    { key: "owed", header: "You owe", align: "right", width: "w-28", cell: (p) => money(Number(totals.get(p.id)?.balance_cents ?? 0)) },
  ];

  return (
    <>
      <PageHeader title="Partners" description="Creators, affiliates and referrers, their tracked links, and what you owe each one." actions={canEdit && partners.length ? <AddPartnerDialog slug={slug} /> : null} />
      <PageBody>
        <DataTable
          caption="Partners"
          columns={columns}
          rows={partners}
          rowKey={(p) => p.id}
          count={partners.length ? `${partners.length} ${partners.length === 1 ? "partner" : "partners"}` : undefined}
          empty={
            <EmptyState
              icon={<IconUsers />}
              title="No partners yet"
              body="Add a creator or affiliate and give them a tracked link. climbOS counts the clicks and what you owe them."
              action={canEdit ? <AddPartnerDialog slug={slug} primary /> : null}
            />
          }
        />
      </PageBody>
    </>
  );
}
