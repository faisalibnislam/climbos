import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import Link from "next/link";
import { Card, EmptyState, Pill } from "@/components/ui";
import { IconArrowRight, IconSpark, IconX } from "@/components/icons";
import type { HowToOutput, PlanExplainOutput } from "@/app/ai-actions";
import { aiStatus, latestRun, latestRunsByTarget, type LatestRun } from "@/lib/ai";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { AiButton } from "../ai-button";
import { PageHeader, PageSkeleton } from "../page-header";
import { AdviceItems } from "./advice-items";
import { RefreshWhileRunning } from "./refresh-while-running";
import { RunAuditForm } from "./run-audit-form";
import { EvidenceChips, HowTo, StatusActions, effortLabel, impactText, type Item } from "./plan-item-parts";

export const metadata: Metadata = { title: "Growth plan" };
export const maxDuration = 60;

export default function PlanPage({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PlanContent params={params} />
    </Suspense>
  );
}

type Issue = { code: string; severity: "critical" | "warning" | "notice"; title: string; count: number; pages: string[]; howToFix: string };

const sevTone = { critical: "bad", warning: "warn", notice: "neutral" } as const;
const sevLabel = { critical: "Fix first", warning: "Worth fixing", notice: "Minor" } as const;
const sevCount = { critical: "urgent", warning: "worth fixing", notice: "minor" } as const;
const sevDot = { critical: "bg-red", warning: "bg-amber", notice: "bg-fg-3" } as const;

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
  const running = audit?.status === "running";
  const [{ data: items }, { data: job }] = await Promise.all([
    audit && !running ? supabase.from("plan_items").select("*").eq("audit_id", audit.id).order("rank") : Promise.resolve({ data: [] }),
    // The worker's job for a running audit, so the page can follow it instead of polling.
    running
      ? supabase.from("job_requests").select("id").eq("workspace_id", ws.id).eq("kind", "site_audit").eq("payload->>audit_id", audit.id).order("created_at", { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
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
      <AdviceItems slug={slug} workspaceId={ws.id} canEdit={canEdit} />
      {!audit ? (
        <EmptyState
          icon={<IconSpark />}
          title="No audit yet"
          body="Enter your website above. climbOS checks up to 30 pages, your mobile speed and how search engines see you, then builds your first plan. It takes about a minute."
        />
      ) : audit.status === "failed" ? (
        <EmptyState icon={<IconX />} title="The last audit didn't finish" body={audit.error ?? "Please run it again."} />
      ) : audit.status === "running" ? (
        <div className="mx-auto flex w-full max-w-lg flex-col gap-3 px-6 py-12">
          <div className="flex flex-col gap-1 text-center">
            <h3 className="text-[15px]">Checking your website</h3>
            <p className="text-[13px] text-fg-2">This takes about a minute. Your plan appears here when it&apos;s done.</p>
          </div>
          <RefreshWhileRunning requestId={job?.id ?? null} />
        </div>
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
                            {impactText(it)} · {effortLabel[it.effort]} · {it.confidence} confidence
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
                        <HowTo slug={slug} item={it} howTo={howTos.get(it.id)?.output} mode={aiMode} canEdit={canEdit} />
                        <EvidenceChips evidence={it.evidence} />
                        <div className="flex flex-wrap items-center gap-1.5">
                          {canEdit ? <StatusActions item={it} /> : null}
                          <Link href={`/app/${slug}/plan/${it.id}`} className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-fg-3 hover:bg-hover hover:text-fg">
                            Open item <IconArrowRight width={12} height={12} />
                          </Link>
                        </div>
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
                  <Metric label="Main content loads" value={speed.lcpMs != null ? `${(speed.lcpMs / 1000).toFixed(1)}s` : "–"} />
                  <Metric label="Page jumps" value={speed.cls != null ? (speed.cls <= 0.1 ? "Steady" : speed.cls <= 0.25 ? "Some" : "A lot") : "–"} />
                </div>
              ) : null}
            </Card>
            <Card className="overflow-hidden">
              <div className="flex flex-col gap-2 border-b border-line px-4 py-3">
                <p className="text-xs font-medium text-fg-2">
                  {issues.length ? `${issues.length} ${issues.length === 1 ? "issue" : "issues"} found` : "No issues found"}
                </p>
                {issues.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {(["critical", "warning", "notice"] as const).map((sev) => {
                      const n = issues.filter((i) => i.severity === sev).length;
                      return n ? (
                        <Pill key={sev} tone={sevTone[sev]}>
                          {n} {sevCount[sev]}
                        </Pill>
                      ) : null;
                    })}
                  </div>
                ) : null}
              </div>
              <ul className="max-h-[420px] overflow-auto">
                {issues.map((i) => (
                  <li key={i.code} className="border-b border-line last:border-0">
                    <details className="group/issue">
                      <summary className="flex cursor-pointer list-none items-start gap-2 px-4 py-2.5 hover:bg-hover">
                        <span className={`mt-1.5 size-2 shrink-0 rounded-full ${sevDot[i.severity]}`} aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13px]">{i.title}</span>
                          <span className="text-xs text-fg-3">
                            {sevLabel[i.severity]} · {i.count === 1 ? "on 1 page" : `on ${i.count} pages`}
                          </span>
                        </span>
                      </summary>
                      <p className="px-4 pb-3 pl-8 text-xs text-fg-2">{i.howToFix}</p>
                    </details>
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
