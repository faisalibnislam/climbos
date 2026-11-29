import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { setPlanItemStatus } from "@/app/audit-actions";
import { Button, Card, EmptyState, Pill } from "@/components/ui";
import { IconCheck, IconSpark, IconX } from "@/components/icons";
import type { HowToOutput, PlanExplainOutput } from "@/app/ai-actions";
import { aiStatus, latestRun, latestRunsByTarget, type LatestRun } from "@/lib/ai";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { AiButton } from "../ai-button";
import { PageHeader, PageSkeleton } from "../page-header";
import { RefreshWhileRunning } from "./refresh-while-running";
import { RunAuditForm } from "./run-audit-form";

export const metadata: Metadata = { title: "Growth plan" };
export const maxDuration = 60;

export default function PlanPage({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PlanContent params={params} />
    </Suspense>
  );
}

type Evidence = { kind: string; ref: string; detail: string; pages?: string[] };
type Item = {
  id: string; key: string; module: string; title: string; why: string; steps: string[]; evidence: Evidence[];
  effort: "low" | "medium" | "high"; impact: { metric: string; low: number; high: number; unit: string };
  confidence: "low" | "medium" | "high"; cost_credits: number; status: "suggested" | "accepted" | "dismissed" | "done"; rank: number;
};
type Issue = { code: string; severity: "critical" | "warning" | "notice"; title: string; count: number; pages: string[]; howToFix: string };

const sevTone = { critical: "bad", warning: "warn", notice: "neutral" } as const;
const effortLabel = { low: "Quick", medium: "Some work", high: "Big job" };
const fmt = (n: number, unit: string) => (unit === "%" ? `${n}%` : `${n.toLocaleString("en-GB")}`);

async function PlanContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: profile }, { data: audits }] = await Promise.all([
    supabase.from("business_profiles").select("website_url").eq("workspace_id", ws.id).maybeSingle(),
    supabase
      .from("site_audits")
      .select("id, url, status, score, stats, pagespeed, issues, error, plan_summary, started_at, finished_at")
      .eq("workspace_id", ws.id)
      .order("started_at", { ascending: false })
      .limit(1),
  ]);
  const audit = audits?.[0];
  const { data: items } = audit
    ? await supabase.from("plan_items").select("*").eq("audit_id", audit.id).order("rank")
    : { data: [] };
  const canEdit = ws.role !== "viewer";
  const planItems = (items ?? []) as Item[];
  const done = audit?.status === "done";
  const [ai, explained, howTos] = done
    ? await Promise.all([
        aiStatus(supabase, ws.id),
        latestRun<PlanExplainOutput>(supabase, ws.id, "plan_explain", audit.id),
        latestRunsByTarget<HowToOutput>(supabase, ws.id, "plan_howto", planItems.map((i) => i.id)),
      ])
    : [null, null, new Map<string, LatestRun<HowToOutput>>()];
  const aiMode = ai?.access.kind ?? "off";
  const issues = ((audit?.issues ?? []) as Issue[]).slice().sort((a, b) => ["critical", "warning", "notice"].indexOf(a.severity) - ["critical", "warning", "notice"].indexOf(b.severity));
  const speed = audit?.pagespeed as { performance: number | null; lcpMs: number | null; cls: number | null } | null;

  return (
    <>
      <PageHeader
        title="Growth plan"
        subtitle="climbOS audits your website and ranks what to do next by likely impact for the effort."
        actions={canEdit ? <RunAuditForm slug={slug} defaultUrl={audit?.url ?? profile?.website_url ?? ""} /> : null}
      />
      {!audit ? (
        <EmptyState
          icon={<IconSpark />}
          title="No audit yet"
          body="Enter your website above. climbOS checks up to 30 pages, your mobile speed and how search engines see you, then builds your first plan. It takes about a minute."
        />
      ) : audit.status === "failed" ? (
        <EmptyState icon={<IconX />} title="The last audit didn't finish" body={audit.error ?? "Please run it again."} />
      ) : audit.status === "running" ? (
        <>
          <RefreshWhileRunning />
          <EmptyState icon={<IconSpark />} title="Audit running" body="This takes about a minute. The results appear here when it's done." />
        </>
      ) : (
        <div className="grid gap-6 p-6 xl:grid-cols-[1fr_360px]">
          <div className="flex flex-col gap-4">
            {explained?.output.summary ? (
              <div className="flex flex-col gap-1">
                <p className="text-[13px] text-fg-2">{explained.output.summary}</p>
                <p className="text-[11px] text-fg-3">Reworded by AI from the audit. Numbers and evidence are unchanged.</p>
              </div>
            ) : audit.plan_summary ? <p className="text-[13px] text-fg-2">{audit.plan_summary}</p> : null}
            {canEdit && planItems.length ? (
              <AiButton slug={slug} feature="plan_explain" mode={aiMode} fields={{ audit: audit.id }} label={explained ? "Explain again" : "Explain this plan"} pendingLabel="Explaining…" />
            ) : null}
            <Card className="overflow-hidden">
              <ol>
                {planItems.map((it) => (
                  <li key={it.id} className={`group border-b border-line last:border-0 ${it.status === "dismissed" ? "opacity-50" : ""}`}>
                    <details className="[&[open]_.chev]:rotate-90">
                      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-hover">
                        <span className="tnum w-5 text-xs text-fg-3">{it.rank}</span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-medium">{it.title}</p>
                          <p className="truncate text-xs text-fg-3">
                            {it.impact.metric}: +{fmt(it.impact.low, it.impact.unit)}–{fmt(it.impact.high, it.impact.unit)} · {effortLabel[it.effort]} · {it.confidence} confidence
                          </p>
                        </div>
                        {it.status === "accepted" ? <Pill tone="good">On the list</Pill> : it.status === "done" ? <Pill tone="good">Done</Pill> : null}
                        <svg className="chev text-fg-3 transition-transform duration-150" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="m4.5 3 3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
                      </summary>
                      <div className="flex flex-col gap-3 px-4 pb-4 pl-12">
                        <p className="text-[13px] text-fg-2">{explained?.output.items[it.key] ?? it.why}</p>
                        {it.steps.length ? (
                          <ul className="list-disc pl-4 text-[13px] text-fg-2">{it.steps.map((s) => <li key={s}>{s}</li>)}</ul>
                        ) : null}
                        {howTos.get(it.id) ? (
                          <div className="flex flex-col gap-1.5 rounded-md border border-line bg-surface-2 p-3">
                            <p className="text-xs font-medium">How to do it</p>
                            <ol className="list-decimal pl-4 text-[13px] text-fg-2">{howTos.get(it.id)!.output.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
                            <p className="text-[11px] text-fg-3">Written by AI from this item and its evidence only. Check before acting.</p>
                          </div>
                        ) : null}
                        {canEdit && !howTos.get(it.id) ? (
                          <AiButton slug={slug} feature="plan_howto" mode={aiMode} fields={{ item: it.id }} pendingLabel="Writing steps…" />
                        ) : null}
                        <div className="flex flex-wrap gap-1.5">
                          {it.evidence.map((e, i) => (
                            <span key={i} title={(e.pages ?? []).slice(0, 10).join("\n")} className="rounded-md border border-line bg-surface-2 px-2 py-0.5 text-xs text-fg-2">
                              {e.detail}
                            </span>
                          ))}
                        </div>
                        {canEdit ? (
                          <div className="flex gap-1.5">
                            {it.status !== "accepted" ? <StatusButton id={it.id} status="accepted" label="Add to my list" primary /> : <StatusButton id={it.id} status="done" label="Mark done" primary />}
                            {it.status !== "dismissed" ? <StatusButton id={it.id} status="dismissed" label="Not now" /> : <StatusButton id={it.id} status="suggested" label="Restore" />}
                          </div>
                        ) : null}
                      </div>
                    </details>
                  </li>
                ))}
              </ol>
            </Card>
          </div>

          <div className="flex flex-col gap-4">
            <Card className="flex flex-col gap-3 p-4">
              <div className="flex items-baseline justify-between">
                <p className="text-xs text-fg-3">Site health</p>
                <p className="text-xs text-fg-3">{(audit.stats as { pagesCrawled?: number })?.pagesCrawled ?? 0} pages checked</p>
              </div>
              <div className="flex items-end gap-2">
                <span className="figure text-[40px] leading-none">{audit.score ?? 0}</span>
                <span className="pb-1 text-xs text-fg-3">/ 100</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-hover">
                <div className="h-full rounded-full bg-leaf" style={{ width: `${audit.score ?? 0}%` }} />
              </div>
              {speed ? (
                <div className="grid grid-cols-3 gap-2 border-t border-line pt-3 text-center">
                  <Metric label="Mobile speed" value={speed.performance != null ? String(speed.performance) : "–"} />
                  <Metric label="Load (LCP)" value={speed.lcpMs != null ? `${(speed.lcpMs / 1000).toFixed(1)}s` : "–"} />
                  <Metric label="Layout shift" value={speed.cls != null ? speed.cls.toFixed(2) : "–"} />
                </div>
              ) : null}
            </Card>
            <Card className="overflow-hidden">
              <p className="border-b border-line px-4 py-2.5 text-xs font-medium text-fg-2">Issues found <span className="tnum text-fg-3">{issues.length}</span></p>
              <ul className="max-h-[420px] overflow-auto">
                {issues.map((i) => (
                  <li key={i.code} className="flex items-center gap-2 border-b border-line px-4 py-2.5 last:border-0 hover:bg-hover" title={i.howToFix}>
                    <Pill tone={sevTone[i.severity]}>{i.count}</Pill>
                    <span className="min-w-0 flex-1 truncate text-[13px]">{i.title}</span>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        </div>
      )}
    </>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="figure text-[15px]">{value}</span>
      <span className="text-[11px] text-fg-3">{label}</span>
    </div>
  );
}

function StatusButton({ id, status, label, primary }: { id: string; status: string; label: string; primary?: boolean }) {
  return (
    <form action={setPlanItemStatus}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={status} />
      <Button size="sm" variant={primary ? "primary" : "secondary"} type="submit">
        {primary ? <IconCheck /> : null} {label}
      </Button>
    </form>
  );
}
