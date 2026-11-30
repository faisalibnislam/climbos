import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ButtonLink, Card, EmptyState, PageBody, PageHeader, PageSkeleton, Pill, Section, Tooltip } from "@/components/ui";
import { IconFlask, IconPlus } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/supabase/must";
import { workspaceBySlug } from "@/lib/workspaces";
import { channelLabel, count, day, decisionLabel, statusLabel, statusTone, type ExperimentStatus, type Variation } from "./format";

export const metadata: Metadata = { title: "Experiments" };

export default function Experiments({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} />}>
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
  const [list, totals] = await Promise.all([
    supabase
      .from("experiments")
      .select("id, name, hypothesis, channel, metric_name, status, variations, planned_units_per_variation, started_at, ended_at, decision, created_at")
      .eq("workspace_id", ws.id)
      .order("created_at", { ascending: false }),
    // Summed in SQL: a row download stopped at 1,000 rows and under-counted long tests.
    supabase.rpc("experiment_unit_totals", { ws: ws.id }),
  ]);
  const rows = (must(list, "experiments") ?? []) as Row[];
  // Units per experiment and version, for progress towards the planned sample.
  const units = new Map<string, Map<string, number>>();
  for (const r of (must(totals, "experiment totals") ?? []) as { experiment_id: string; variation_key: string; units: number | string }[]) {
    const m = units.get(r.experiment_id) ?? new Map<string, number>();
    m.set(r.variation_key, Number(r.units));
    units.set(r.experiment_id, m);
  }
  const canEdit = ws.role !== "viewer";
  const order: ExperimentStatus[] = ["running", "draft", "stopped"];
  const sectionTitle = { running: "Running", draft: "Drafts", stopped: "Learning ledger" } as const;
  const newHref = `/app/${slug}/experiments/new`;

  return (
    <>
      <PageHeader
        title="Experiments"
        description="Test one change at a time and let the numbers decide."
        actions={canEdit && rows.length ? <ButtonLink href={newHref}><IconPlus /> New experiment</ButtonLink> : null}
      />
      <PageBody width="dashboard">
        {rows.length === 0 ? (
          <Card>
            <EmptyState
              icon={<IconFlask />}
              title="No experiments yet"
              body="Try a new headline, a shorter form or an email subject. climbOS works out how many visitors you need and tells you plainly when there's an answer."
              action={canEdit ? <ButtonLink href={newHref}><IconPlus /> Plan an experiment</ButtonLink> : undefined}
            />
          </Card>
        ) : (
          order.map((status) => {
            const group = rows.filter((r) => r.status === status);
            if (!group.length) return null;
            return (
              <Section
                key={status}
                title={
                  <span className="flex items-center gap-2">
                    {sectionTitle[status]}
                    <span className="tnum grid h-4 min-w-4 place-items-center rounded-full bg-hover px-1 text-caption text-fg-2">{group.length}</span>
                  </span>
                }
              >
                <Card className="overflow-hidden">
                  <ul className="divide-y divide-line">
                    {group.map((r) => {
                      const per = units.get(r.id);
                      const min = per ? Math.min(...r.variations.map((v) => per.get(v.key) ?? 0)) : 0;
                      const progress = r.planned_units_per_variation ? Math.min(1, min / r.planned_units_per_variation) : null;
                      return (
                        <li key={r.id}>
                          <Link href={`/app/${slug}/experiments/${r.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 hover:bg-hover">
                            <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
                              <p className="truncate text-ui font-medium">{r.name}</p>
                              <p className="truncate text-meta text-fg-2">
                                {channelLabel[r.channel] ?? r.channel}: {r.metric_name}, {r.variations.length} versions. {r.started_at ? `Started ${day(r.started_at)}` : `Created ${day(r.created_at)}`}
                              </p>
                            </div>
                            {status === "running" && progress !== null ? (
                              <Tooltip content={`${count(min)} of ${count(r.planned_units_per_variation!)} per version`}>
                                <span className="flex w-36 items-center gap-2">
                                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-hover">
                                    <span className="block h-full rounded-full bg-leaf" style={{ width: `${Math.round(progress * 100)}%` }} />
                                  </span>
                                  <span className="tnum w-9 text-right text-meta text-fg-2">{Math.round(progress * 100)}%</span>
                                </span>
                              </Tooltip>
                            ) : null}
                            {r.decision ? <Pill tone="neutral">{decisionLabel[r.decision]}</Pill> : <Pill tone={statusTone[r.status]}>{statusLabel[r.status]}</Pill>}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              </Section>
            );
          })
        )}
      </PageBody>
    </>
  );
}
