import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { analyseExperiment, type Analysis, type VariationCounts } from "@climbos/experiments";
import { deleteDraftExperiment, requestExperimentStart } from "@/app/experiment-actions";
import { ButtonLink, Card, InfoTip, Pill } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { IconArrowRight, IconFlask } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { channelLabel, count, day, daysBetween, decisionLabel, pct, requestTime, signedPct, statusLabel, statusTone, verdictTone, type ExperimentStatus, type Variation } from "../format";
import { EffectBar } from "./effect-bar";
import { CsvForm, RecordDayForm, StopForm } from "./forms";

export const metadata: Metadata = { title: "Experiment" };

export default function ExperimentPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ExperimentContent params={params} />
    </Suspense>
  );
}

type Experiment = {
  id: string;
  name: string;
  hypothesis: string;
  channel: string;
  metric_name: string;
  metric_kind: "proportion" | "mean";
  metric_direction: "increase" | "decrease";
  unit_name: string;
  variations: Variation[];
  hash_seed: string;
  baseline_value: number | null;
  mde: number | null;
  alpha: number;
  power: number;
  daily_units: number | null;
  planned_units_per_variation: number | null;
  planned_days: number | null;
  decision_rule: string | null;
  status: ExperimentStatus;
  start_approval_id: string | null;
  started_at: string | null;
  ended_at: string | null;
  decision: string | null;
  decision_reasoning: string | null;
  decided_at: string | null;
  plan_item_id: string | null;
  created_at: string;
};

type ResultRow = { day: string; variation_key: string; units: number; conversions: number; sum: number; sum_squares: number; source: string };

const approvalNote = { pending: "Waiting for approval", approved: "Approved", rejected: "The request was rejected", expired: "The request expired because the setup changed" } as const;

async function ExperimentContent({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: e }, { data: resultRows }] = await Promise.all([
    supabase.from("experiments").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle<Experiment>(),
    supabase.from("experiment_results").select("day, variation_key, units, conversions, sum, sum_squares, source").eq("experiment_id", id).order("day", { ascending: false }).limit(5000),
  ]);
  if (!e) notFound();
  const [{ data: approval }, { data: planItem }] = await Promise.all([
    e.start_approval_id ? supabase.from("approvals").select("status").eq("id", e.start_approval_id).maybeSingle<{ status: keyof typeof approvalNote }>() : Promise.resolve({ data: null }),
    e.plan_item_id ? supabase.from("plan_items").select("title").eq("id", e.plan_item_id).maybeSingle<{ title: string }>() : Promise.resolve({ data: null }),
  ]);

  const rows = (resultRows ?? []) as ResultRow[];
  const canEdit = ws.role !== "viewer";
  const now = requestTime();
  const today = new Date(now).toISOString().slice(0, 10);
  const totals = new Map<string, VariationCounts>(
    e.variations.map((v) => [v.key, { key: v.key, name: v.name, weight: v.weight, units: 0, conversions: 0, sum: 0, sumSquares: 0 }]),
  );
  for (const r of rows) {
    const t = totals.get(r.variation_key);
    if (!t) continue;
    t.units += r.units;
    t.conversions += Number(r.conversions);
    t.sum += Number(r.sum);
    t.sumSquares += Number(r.sum_squares);
  }
  const daysRunning = e.started_at ? daysBetween(e.started_at, e.ended_at, now) : 0;
  const analysis =
    e.status === "draft"
      ? null
      : analyseExperiment({
          metricKind: e.metric_kind,
          direction: e.metric_direction,
          variations: e.variations.map((v) => totals.get(v.key)!),
          alpha: Number(e.alpha),
          plannedUnitsPerVariation: e.planned_units_per_variation,
          daysRunning,
        });
  const suggested = analysis?.verdict.status === "winner" ? "ship" : analysis?.verdict.status === "loser" ? "keep_control" : null;
  const byDay = groupByDay(rows);

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <Link href={`/app/${slug}/experiments`} className="text-xs text-fg-3 hover:text-fg">Experiments /</Link>
          <h1 className="text-xl tracking-tight">{e.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-fg-2">
            <Pill tone={statusTone[e.status]}>{statusLabel[e.status]}</Pill>
            <span>{channelLabel[e.channel] ?? e.channel} · {e.metric_name} per {e.unit_name.replace(/s$/, "")}</span>
            {e.started_at ? <span className="text-fg-2">· {day(e.started_at)}{e.ended_at ? ` to ${day(e.ended_at)}` : ""} ({daysRunning} day{daysRunning === 1 ? "" : "s"})</span> : null}
          </div>
        </div>
        {e.status === "draft" && canEdit ? (
          <div className="flex items-center gap-2">
            <form action={deleteDraftExperiment}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="id" value={e.id} />
              <SubmitButton variant="ghost" size="sm">Delete draft</SubmitButton>
            </form>
            {approval?.status === "pending" ? (
              <ButtonLink href={`/app/${slug}/approvals`} variant="secondary">Waiting for approval <IconArrowRight /></ButtonLink>
            ) : (
              <form action={requestExperimentStart}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="id" value={e.id} />
                <SubmitButton icon={<IconFlask />}>Ask to start</SubmitButton>
              </form>
            )}
          </div>
        ) : null}
      </div>

      {e.status === "draft" ? (
        <Card className="p-4 text-[13px] text-fg-2">
          {approval ? <p className="mb-1 font-medium text-fg">{approvalNote[approval.status]}.</p> : null}
          Nothing changes for your customers yet. Once an owner or editor approves the start in Approvals, the experiment begins and you can record results. The setup and decision rule are locked from then on.
        </Card>
      ) : analysis ? (
        <Results analysis={analysis} e={e} />
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex flex-col gap-4">
          {e.status !== "draft" && canEdit ? (
            <>
              <RecordDayForm slug={slug} id={e.id} variations={e.variations} kind={e.metric_kind} unit={e.unit_name} today={today} />
              <CsvForm slug={slug} id={e.id} kind={e.metric_kind} />
            </>
          ) : null}
          {byDay.length ? <DailyLog days={byDay} variations={e.variations} kind={e.metric_kind} /> : null}
        </div>
        <div className="flex flex-col gap-4">
          {e.status === "stopped" ? (
            <Card className="p-4">
              <p className="text-xs font-medium text-fg-2">Decision{e.decided_at ? ` · ${day(e.decided_at)}` : ""}</p>
              <p className="mt-1 text-[15px]">{decisionLabel[e.decision ?? ""] ?? e.decision}</p>
              <p className="mt-1 whitespace-pre-line text-[13px] text-fg-2">{e.decision_reasoning}</p>
            </Card>
          ) : null}
          {e.status !== "draft" && canEdit ? <StopForm slug={slug} id={e.id} running={e.status === "running"} suggested={suggested} /> : null}
          <PlanCard e={e} planItem={planItem?.title ?? null} />
        </div>
      </div>
    </div>
  );
}

function Results({ analysis, e }: { analysis: Analysis; e: Experiment }) {
  const { verdict } = analysis;
  const variants = analysis.variations.slice(1);
  const domain = Math.max(0.05, ...variants.flatMap((r) => (r.decisionCi ? [Math.abs(r.decisionCi[0]), Math.abs(r.decisionCi[1])] : []))) * 1.1;
  const inverse = e.metric_direction === "decrease";
  const isProportion = e.metric_kind === "proportion";
  const fmtValue = (v: number) => (isProportion ? pct(v, 2) : v.toLocaleString("en-GB", { maximumFractionDigits: 2 }));
  const sequential = analysis.progress === null || analysis.progress < 1;

  return (
    <>
      {analysis.srm ? (
        <div role="alert" className="rounded-lg border border-red/30 bg-red-soft px-4 py-3 text-[13px] text-red">
          <p className="flex items-center gap-1.5 font-medium">
            The traffic split looks off
            <InfoTip label="Why the split matters">
              Each version should get the share of {e.unit_name} you planned. When it doesn&apos;t, something in the setup is favouring one version, so the numbers can&apos;t be compared fairly.
            </InfoTip>
          </p>
          <p>The versions didn&apos;t get the share of {e.unit_name} the plan set. Check that every version is shown and counted the same way before trusting any result below.</p>
        </div>
      ) : null}
      <Card className="flex flex-col gap-3 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={verdictTone[verdict.status]}>{verdictLabel[verdict.status]}</Pill>
          {analysis.progress !== null ? (
            <div className="flex min-w-48 flex-1 items-center gap-2 sm:max-w-72 sm:flex-none">
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-hover">
                <div className="h-full rounded-full bg-leaf" style={{ width: `${Math.round(analysis.progress * 100)}%` }} />
              </div>
              <span className="tnum text-xs text-fg-2">{Math.round(analysis.progress * 100)}% of the data needed</span>
            </div>
          ) : null}
        </div>
        <h2 className="text-[17px] tracking-tight">{verdict.headline}</h2>
        <p className="max-w-3xl text-[13px] text-fg-2">{verdict.detail}</p>
      </Card>

      <Card className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-[13px]">
          <thead>
            <tr className="border-b border-line text-left text-xs text-fg-3">
              <th className="px-4 py-2 font-medium">Version</th>
              <th className="px-4 py-2 text-right font-medium capitalize">{e.unit_name}</th>
              {isProportion ? <th className="px-4 py-2 text-right font-medium">Converted</th> : null}
              <th className="px-4 py-2 text-right font-medium">{isProportion ? "Rate" : "Average"}</th>
              <th className="px-4 py-2 text-right font-medium">Change</th>
              <th className="px-4 py-2 font-medium">
                <span className="inline-flex items-center gap-1">
                  Likely range
                  <InfoTip>Where the real change probably sits. If the whole bar is on one side of zero, the difference is real.</InfoTip>
                </span>
              </th>
              <th className="px-4 py-2 text-right font-medium">
                <span className="inline-flex items-center gap-1">
                  Chance it&apos;s better
                  <InfoTip>How likely this version beats the current one, assuming most changes make only a small difference.</InfoTip>
                </span>
              </th>
              <th className="px-4 py-2 text-right font-medium">
                <span className="inline-flex items-center gap-1">
                  Luck score
                  <InfoTip>How easily a gap this big could happen by pure chance (the p-value). Under 0.05 usually means it isn&apos;t luck.</InfoTip>
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {analysis.variations.map((r, i) => {
              const v = e.variations[i]!;
              const counts = r.fixed;
              const ci = r.decisionCi;
              const tone = ci ? ((inverse ? ci[1] < 0 : ci[0] > 0) ? "good" : (inverse ? ci[0] > 0 : ci[1] < 0) ? "bad" : "neutral") : "neutral";
              return (
                <tr key={r.key} className="border-b border-line last:border-0 hover:bg-hover">
                  <td className="px-4 py-2.5">
                    <p className="font-medium">{r.name}</p>
                    <p className="text-xs text-fg-2">{i === 0 ? "Current version" : `Version ${String.fromCharCode(65 + i)}`} · {pct(v.weight, 0)} of traffic</p>
                  </td>
                  <td className="tnum px-4 py-2.5 text-right">{count(r.units)}</td>
                  {isProportion ? <td className="tnum px-4 py-2.5 text-right">{count(r.conversions)}</td> : null}
                  <td className="tnum px-4 py-2.5 text-right">{r.units ? fmtValue(r.value) : "–"}</td>
                  <td className="tnum px-4 py-2.5 text-right">{i === 0 || !counts || counts.error ? "–" : signedPct(counts.expected)}</td>
                  <td className="px-4 py-1.5">
                    {i > 0 && ci && !counts?.error ? (
                      <div className="flex items-center gap-2">
                        <EffectBar ci={ci} point={counts!.expected} domain={domain} tone={tone} />
                        <span className="tnum whitespace-nowrap text-xs text-fg-2">{signedPct(ci[0])} to {signedPct(ci[1])}</span>
                      </div>
                    ) : i === 0 ? <span className="text-xs text-fg-2">Compared against</span> : <span className="text-xs text-fg-2">Not enough data</span>}
                  </td>
                  <td className="tnum px-4 py-2.5 text-right">{i > 0 && r.bayesian && !r.bayesian.error ? pct(r.bayesian.chanceToWin) : "–"}</td>
                  <td className="tnum px-4 py-2.5 text-right">{i > 0 && counts && !counts.error ? (counts.pValue < 0.001 ? "< 0.001" : counts.pValue.toFixed(3)) : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="border-t border-line px-4 py-2 text-xs text-fg-2">
          {sequential
            ? "The test isn't finished, so the range is kept extra wide. That means you can check every day without being fooled by an early lucky streak."
            : "The planned amount of data is in, so the range is the usual 95% range."}
        </p>
      </Card>
    </>
  );
}

const verdictLabel = {
  no_data: "No data",
  srm: "Check the split",
  too_early: "Too early",
  not_enough_data: "Not enough data",
  keep_going: "Keep going",
  winner: "Winner",
  loser: "Current version wins",
  no_difference: "No clear difference",
} as const;

type DayRow = { day: string; cells: Map<string, ResultRow> };

function groupByDay(rows: ResultRow[]): DayRow[] {
  const m = new Map<string, Map<string, ResultRow>>();
  for (const r of rows) {
    const d = m.get(r.day) ?? new Map<string, ResultRow>();
    d.set(r.variation_key, r);
    m.set(r.day, d);
  }
  return [...m.entries()].map(([d, cells]) => ({ day: d, cells }));
}

function DailyLog({ days, variations, kind }: { days: DayRow[]; variations: Variation[]; kind: "proportion" | "mean" }) {
  return (
    <Card className="overflow-x-auto">
      <p className="border-b border-line px-4 py-2.5 text-xs font-medium text-fg-2">Daily numbers</p>
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b border-line text-left text-xs text-fg-3">
            <th className="px-4 py-2 font-medium">Day</th>
            {variations.map((v) => <th key={v.key} className="max-w-40 truncate px-4 py-2 text-right font-medium">{v.name}</th>)}
          </tr>
        </thead>
        <tbody>
          {days.slice(0, 60).map((d) => (
            <tr key={d.day} className="border-b border-line last:border-0 hover:bg-hover">
              <td className="tnum px-4 py-2 text-fg-2">{new Date(`${d.day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}</td>
              {variations.map((v) => {
                const c = d.cells.get(v.key);
                return (
                  <td key={v.key} className="tnum px-4 py-2 text-right">
                    {c ? (kind === "proportion" ? `${count(Number(c.conversions))} / ${count(c.units)}` : `${count(c.units)} · avg ${(c.units ? Number(c.sum) / c.units : 0).toLocaleString("en-GB", { maximumFractionDigits: 2 })}`) : <span className="text-fg-3">–</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function PlanCard({ e, planItem }: { e: Experiment; planItem: string | null }) {
  const isProportion = e.metric_kind === "proportion";
  const facts: [string, string][] = [
    ["Metric", `${e.metric_name} (${isProportion ? "yes or no" : "an amount"}, better when it ${e.metric_direction === "increase" ? "goes up" : "goes down"})`],
    ["Traffic split", e.variations.map((v) => `${v.name} ${pct(v.weight, 0)}`).join(", ")],
  ];
  if (e.baseline_value !== null) facts.push(["Rate today", isProportion ? `${Number(e.baseline_value)}%` : String(Number(e.baseline_value))]);
  if (e.mde !== null) facts.push(["Smallest change", `${Math.round(Number(e.mde) * 1000) / 10}%`]);
  if (e.planned_units_per_variation) facts.push(["Data needed", `${count(e.planned_units_per_variation)} ${e.unit_name} per version`]);
  if (e.planned_days) facts.push(["Planned length", `${e.planned_days} days`]);
  facts.push(["Certainty", `${Math.round((1 - Number(e.alpha)) * 100)}% sure, ${Math.round(Number(e.power) * 100)}% chance to spot the change`]);
  if (planItem) facts.push(["From the plan", planItem]);

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div>
        <p className="text-xs font-medium text-fg-2">Hypothesis</p>
        <p className="mt-1 whitespace-pre-line text-[13px]">{e.hypothesis}</p>
      </div>
      {e.decision_rule ? (
        <div>
          <p className="text-xs font-medium text-fg-2">Decision rule{e.status !== "draft" ? " (fixed at launch)" : ""}</p>
          <p className="mt-1 whitespace-pre-line text-[13px]">{e.decision_rule}</p>
        </div>
      ) : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 border-t border-line pt-3 text-xs">
        {facts.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-fg-2">{k}</dt>
            <dd className="text-fg-2">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="border-t border-line pt-3 text-xs text-fg-2">
        Each visitor always sees the same version, every time they come back.
      </p>
    </Card>
  );
}
