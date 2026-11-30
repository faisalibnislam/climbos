import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ButtonLink, Card, EmptyState, Pill, Tooltip } from "@/components/ui";
import { IconFlask, IconPlus } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { channelLabel, count, day, decisionLabel, statusLabel, statusTone, type ExperimentStatus, type Variation } from "./format";

export const metadata: Metadata = { title: "Experiments" };

export default function Experiments({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ExperimentsContent params={params} />
    </Suspense>
  );
}

type Row = {
  id: string;
  name: string;
  hypothesis: string;
  channel: string;
  metric_name: string;
  status: ExperimentStatus;
  variations: Variation[];
  planned_units_per_variation: number | null;
  started_at: string | null;
  ended_at: string | null;
  decision: string | null;
  created_at: string;
};

async function ExperimentsContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data }, { data: results }] = await Promise.all([
    supabase
      .from("experiments")
      .select("id, name, hypothesis, channel, metric_name, status, variations, planned_units_per_variation, started_at, ended_at, decision, created_at")
      .eq("workspace_id", ws.id)
      .order("created_at", { ascending: false }),
    supabase.from("experiment_results").select("experiment_id, variation_key, units").eq("workspace_id", ws.id).limit(20000),
  ]);
  const rows = (data ?? []) as Row[];
  // Smallest variation's units, as progress towards the planned sample.
  const units = new Map<string, Map<string, number>>();
  for (const r of results ?? []) {
    const m = units.get(r.experiment_id) ?? new Map<string, number>();
    m.set(r.variation_key, (m.get(r.variation_key) ?? 0) + r.units);
    units.set(r.experiment_id, m);
  }
  const canEdit = ws.role !== "viewer";
  const order: ExperimentStatus[] = ["running", "draft", "stopped"];
  const sectionTitle = { running: "Running", draft: "Drafts", stopped: "Learning ledger" } as const;

  return (
    <>
      <PageHeader
        title="Experiments"
        subtitle="Write the hypothesis and the decision rule before you start, then let the numbers decide. Every result, including the ones that didn't work, stays here."
        actions={canEdit ? <ButtonLink href={`/app/${slug}/experiments/new`}><IconPlus /> New experiment</ButtonLink> : null}
      />
      {rows.length === 0 ? (
        <EmptyState
          icon={<IconFlask />}
          title="No experiments yet"
          body="Test a new headline, a shorter form, an email subject or an ad. climbOS works out how many visitors you need and tells you plainly when there's an answer, and when there isn't one yet."
          action={canEdit ? <ButtonLink href={`/app/${slug}/experiments/new`} variant="secondary"><IconPlus /> Plan an experiment</ButtonLink> : undefined}
        />
      ) : (
        <div className="flex flex-col gap-6 p-6">
          {order.map((status) => {
            const list = rows.filter((r) => r.status === status);
            if (!list.length) return null;
            return (
              <section key={status} className="flex flex-col gap-2">
                <h2 className="flex items-center gap-2 text-xs font-medium text-fg-2">
                  {sectionTitle[status]} <span className="tnum rounded-full bg-hover px-1.5 text-[11px]">{list.length}</span>
                </h2>
                <Card className="overflow-hidden">
                  <ul>
                    {list.map((r) => {
                      const per = units.get(r.id);
                      const min = per ? Math.min(...r.variations.map((v) => per.get(v.key) ?? 0)) : 0;
                      const progress = r.planned_units_per_variation ? Math.min(1, min / r.planned_units_per_variation) : null;
                      return (
                        <li key={r.id} className="border-b border-line last:border-0">
                          <Link href={`/app/${slug}/experiments/${r.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-hover">
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-[13px] font-medium">{r.name}</p>
                              <p className="truncate text-xs text-fg-3">
                                {channelLabel[r.channel] ?? r.channel} · {r.metric_name} · {r.variations.length} versions
                                {r.started_at ? ` · started ${day(r.started_at)}` : ` · created ${day(r.created_at)}`}
                              </p>
                            </div>
                            {status === "running" && progress !== null ? (
                              <Tooltip content={`${count(min)} of ${count(r.planned_units_per_variation!)} per version`}>
                                <div className="flex w-36 items-center gap-2">
                                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-hover">
                                    <div className="h-full rounded-full bg-leaf" style={{ width: `${Math.round(progress * 100)}%` }} />
                                  </div>
                                  <span className="tnum w-9 text-right text-xs text-fg-3">{Math.round(progress * 100)}%</span>
                                </div>
                              </Tooltip>
                            ) : null}
                            {r.decision ? <Pill tone="neutral">{decisionLabel[r.decision]}</Pill> : <Pill tone={statusTone[r.status]}>{statusLabel[r.status]}</Pill>}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
