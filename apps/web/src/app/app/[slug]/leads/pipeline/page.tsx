import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { moveDeal } from "@/app/leads-actions";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { AddDealForm } from "./add-deal-form";

export const metadata: Metadata = { title: "Pipeline" };

export default function Pipeline({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PipelineContent params={params} />
    </Suspense>
  );
}

const STAGES = [
  { key: "lead", label: "Lead" },
  { key: "qualified", label: "Qualified" },
  { key: "booked", label: "Booked or quoted" },
  { key: "won", label: "Won" },
  { key: "lost", label: "Lost" },
] as const;

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency, maximumFractionDigits: 0 }).format(cents / 100);

async function PipelineContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: deals }, { data: companies }] = await Promise.all([
    supabase.from("deals").select("id, title, stage, value_cents, currency, companies(name)").eq("workspace_id", ws.id).order("updated_at", { ascending: false }),
    supabase.from("companies").select("id, name").eq("workspace_id", ws.id).order("name").limit(500),
  ]);
  const canEdit = ws.role !== "viewer";

  return (
    <div className="flex flex-col gap-4 p-6">
      {canEdit ? <AddDealForm slug={slug} companies={companies ?? []} /> : null}
      <div className="grid gap-3 overflow-x-auto pb-2 md:grid-cols-5">
        {STAGES.map((s) => {
          const col = (deals ?? []).filter((d) => d.stage === s.key);
          const total = col.reduce((n, d) => n + Number(d.value_cents), 0);
          return (
            <section key={s.key} className="flex min-w-56 flex-col gap-2 rounded-lg bg-surface-2 p-2">
              <header className="flex items-center justify-between px-1.5 py-1">
                <span className="text-xs font-medium">{s.label} <span className="tnum text-fg-3">{col.length}</span></span>
                <span className="figure text-xs text-fg-3">{total ? money(total, col[0]?.currency ?? "GBP") : ""}</span>
              </header>
              {col.map((d) => (
                <article key={d.id} className="group flex flex-col gap-2 rounded-md border border-line bg-surface p-3 hover:-translate-y-px hover:border-line-3 hover:shadow-sm">
                  <p className="text-[13px] font-medium">{d.title}</p>
                  <div className="flex items-center justify-between text-xs text-fg-3">
                    <span className="truncate">{(d.companies as unknown as { name: string } | null)?.name ?? ""}</span>
                    <span className="figure text-fg-2">{d.value_cents ? money(Number(d.value_cents), d.currency) : ""}</span>
                  </div>
                  {canEdit ? (
                    <form action={moveDeal} className="flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                      <input type="hidden" name="id" value={d.id} />
                      <select name="stage" defaultValue={d.stage} className="h-7 flex-1 rounded-md border border-line-2 bg-surface px-1.5 text-xs">
                        {STAGES.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                      </select>
                      <button type="submit" className="h-7 rounded-md bg-lime px-2 text-xs font-medium text-lime-ink hover:bg-lime-hover">Move</button>
                    </form>
                  ) : null}
                </article>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}
