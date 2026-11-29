import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { EmptyState } from "@/components/ui";
import { IconTrend } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { currencySymbol, workspaceCurrency } from "../currency";
import { AddDealForm } from "./add-deal-form";
import { Board, type BoardDeal } from "./board";

export const metadata: Metadata = { title: "Pipeline" };

export default function Pipeline({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PipelineContent params={params} />
    </Suspense>
  );
}

async function PipelineContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: deals }, { data: companies }, currency] = await Promise.all([
    // "*" so the board picks up the next step once that column exists.
    supabase.from("deals").select("*, companies(name)").eq("workspace_id", ws.id).order("updated_at", { ascending: false }),
    supabase.from("companies").select("id, name").eq("workspace_id", ws.id).order("name").limit(500),
    workspaceCurrency(supabase, ws.id),
  ]);
  const canEdit = ws.role !== "viewer";
  const board: BoardDeal[] = (deals ?? []).map((d) => ({
    id: d.id,
    title: d.title,
    stage: d.stage,
    value_cents: Number(d.value_cents),
    currency: d.currency,
    company: (d.companies as { name: string } | null)?.name ?? null,
    next_step: (d.next_step as string | null | undefined) ?? null,
  }));

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-6">
      {canEdit ? <AddDealForm slug={slug} companies={companies ?? []} symbol={currencySymbol(currency)} /> : null}
      {board.length ? (
        <Board slug={slug} deals={board} canEdit={canEdit} />
      ) : (
        <EmptyState icon={<IconTrend />} title="No deals yet" body="Add a deal above, or open a company and press Create deal. Move deals across the board as they progress." />
      )}
    </div>
  );
}
