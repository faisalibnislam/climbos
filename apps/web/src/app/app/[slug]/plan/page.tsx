import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import Link from "next/link";
import { Banner, buttonClass, DetailsList, Disclosure, EmptyState, PageBody, Pill, Section } from "@/components/ui";
import { IconArrowRight, IconCheck, IconChevronRight, IconSpark, IconX } from "@/components/icons";
import type { HowToOutput, PlanExplainOutput } from "@/app/ai-actions";
import { setPlanItemStatus } from "@/app/audit-actions";
import { aiStatus, latestRun, latestRunsByTarget, type LatestRun } from "@/lib/ai";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { AiButton } from "../ai-button";
import { PageHeader, PageSkeleton } from "../page-header";
import { AdviceItems } from "./advice-items";
import { RefreshWhileRunning } from "./refresh-while-running";
import { RunAuditForm } from "./run-audit-form";
import { SiteVitals } from "./site-vitals";
import { EvidenceChips, HowTo, PLAN_ITEM_COLUMNS, PlanTags, impactText, type Item } from "./plan-item-parts";
import { PlanStatusActions, PlanStatusTag } from "./plan-status";
import { loadPlanItemRuns, PlanItemRunAction, PlanItemRunTag, type ItemRun } from "./plan-item-run";
import { StatusScope } from "./status-scope";

export const metadata: Metadata = { title: "Growth plan" };
export const maxDuration = 60;

export default function PlanPage({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} title="Growth plan" label="Loading your growth plan" />}>
      <PlanContent params={params} />
    </Suspense>
  );
}

type Issue = { code: string; severity: "critical" | "warning" | "notice"; title: string; count: number; pages: string[]; howToFix: string };

const sevTone = { critical: "bad", warning: "warn", notice: "neutral" } as const;
const sevLabel = { critical: "Fix first", warning: "Worth fixing", notice: "Minor" } as const;
const sevCount = { critical: "urgent", warning: "worth fixing", notice: "minor" } as const;
const sevDot = { critical: "bg-red", warning: "bg-amber", notice: "bg-fg-3" } as const;
const SEVERITIES = ["critical", "warning", "notice"] as const;

type Audit = {
  id: string;
  url: string;
  status: "running" | "done" | "failed";
  score: number | null;
  stats: unknown;
  pagespeed: unknown;
  issues: unknown;
  error: string | null;
  plan_summary: string | null;
};

async function PlanContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const canEdit = ws.role !== "viewer";
  // One round: the website, the newest audit with its plan embedded, and AI access.
  const [profileRes, auditRes, ai] = await Promise.all([
    supabase.from("business_profiles").select("website_url").eq("workspace_id", ws.id).maybeSingle(),
    supabase
      .from("site_audits")
      .select(`id, url, status, score, stats, pagespeed, issues, error, plan_summary, started_at, finished_at, plan_items(${PLAN_ITEM_COLUMNS})`)
      .eq("workspace_id", ws.id)
      .order("started_at", { ascending: false })
      .order("rank", { referencedTable: "plan_items" })
      .limit(1),
    canEdit ? aiStatus(supabase, ws.id) : Promise.resolve(null),
  ]);
  const profile = must(profileRes, "your website");
  const audit = mustRows(auditRes, "your growth plan")[0] as (Audit & { plan_items: Item[] | null }) | undefined;
  const running = audit?.status === "running";
  const done = audit?.status === "done";
  const planItems = done ? (audit.plan_items ?? []) : [];
  // Second round, only what depends on the audit: its AI rewording, or the worker's job while it runs.
  const [explained, howTos, job, itemRuns] = await Promise.all([
    done ? latestRun<PlanExplainOutput>(supabase, ws.id, "plan_explain", audit.id) : null,
    done ? latestRunsByTarget<HowToOutput>(supabase, ws.id, "plan_howto", planItems.map((i) => i.id)) : new Map<string, LatestRun<HowToOutput>>(),
    // The worker's job for a running audit, so the page can follow it instead of polling.
    running
      ? supabase.from("job_requests").select("id").eq("workspace_id", ws.id).eq("kind", "site_audit").eq("payload->>audit_id", audit.id).order("created_at", { ascending: false }).limit(1).maybeSingle().then((r) => r.data)
      : null,
    // Each item's latest Make it happen run.
    done ? loadPlanItemRuns(supabase, ws.id, planItems.map((i) => i.id)) : ({} as Record<string, ItemRun>),
  ]);
  const aiMode = ai?.access.kind ?? "off";
  const issues = ((audit?.issues ?? []) as Issue[]).slice().sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
  const speed = audit?.pagespeed as { performance: number | null; lcpMs: number | null; cls: number | null } | null;
  const siteUrl = audit?.url ?? profile?.website_url ?? "";

  return (
    <>
      <PageHeader
        title="Growth plan"
        description="climbOS checks your website and ranks what to fix first."
        actions={canEdit && audit && !running ? <RunAuditForm slug={slug} url={siteUrl} label="Check again" variant="secondary" /> : null}
      />
      <PageBody width="dashboard">
        {/* Streams in on its own, so the plan doesn't wait for the recommendations' runs. */}
        <Suspense fallback={null}>
          <AdviceItems slug={slug} workspaceId={ws.id} canEdit={canEdit} />
        </Suspense>
        {!audit ? (
          <Section card>
            <EmptyState
              icon={<IconSpark />}
              title="Check your website"
              body="climbOS looks at up to 30 pages, your mobile speed and how search engines see you, then ranks what to fix. It takes about a minute."
              action={canEdit ? <RunAuditForm slug={slug} url={siteUrl} align="center" /> : undefined}
            />
          </Section>
        ) : audit.status === "failed" ? (
          <Section card>
            <EmptyState
              icon={<IconX />}
              title="The last check didn't finish"
              body={audit.error ?? "The site may be blocking us or answering slowly."}
              action={canEdit ? <RunAuditForm slug={slug} url={siteUrl} label="Try again" align="center" /> : undefined}
            />
          </Section>
        ) : running ? (
          <div className="mx-auto flex w-full max-w-form flex-col gap-3 py-6">
            <RefreshWhileRunning requestId={job?.id ?? null} />
          </div>
        ) : (
          <div className="grid items-start gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="flex min-w-0 flex-col gap-4">
              {canEdit && aiMode === "off" ? (
                <Banner icon={<IconSpark />} action={<Pill>Coming soon</Pill>}>
                  Plain-language explanations and step-by-step help for each item.
                </Banner>
              ) : null}
              {explained?.output.summary || audit.plan_summary ? (
                <div className="flex max-w-prose flex-col gap-1">
                  <p className="text-body text-fg-2">{explained?.output.summary ?? audit.plan_summary}</p>
                  {explained?.output.summary ? <p className="text-meta text-fg-2">Reworded by AI from the check. Numbers and evidence are unchanged.</p> : null}
                </div>
              ) : null}
              {canEdit && planItems.length && aiMode !== "off" ? (
                <AiButton slug={slug} feature="plan_explain" mode={aiMode} fields={{ audit: audit.id }} label={explained ? "Explain again" : "Explain this plan"} pendingLabel="Explaining…" />
              ) : null}
              <Section card flush title="What to do next" description={`${planItems.length} ${planItems.length === 1 ? "item" : "items"}, most useful first`}>
                {planItems.length ? (
                  <ol className="border-t border-line">
                    {planItems.map((it) => (
                      <StatusScope
                        key={it.id}
                        as="li"
                        action={setPlanItemStatus}
                        status={it.status}
                        fields={{ id: it.id }}
                        className="group border-b border-line last:border-0 data-[status=dismissed]:[&_.plan-title]:text-fg-2"
                      >
                        <Disclosure
                          chevron={false}
                          summaryClassName="flex items-start gap-3 rounded-none px-4 py-3 hover:bg-hover"
                          summary={
                            <>
                              <span className="tnum w-5 pt-px text-meta text-fg-2">{it.rank}</span>
                              <div className="flex min-w-0 flex-1 flex-col gap-1">
                                <p className="plan-title text-ui font-medium [overflow-wrap:anywhere]">{it.title}</p>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-meta text-fg-2">{impactText(it)}</span>
                                  <PlanTags item={it} />
                                  <PlanStatusTag />
                                  <PlanItemRunTag run={itemRuns[it.id]} />
                                </div>
                              </div>
                              <IconChevronRight className="mt-0.5 size-3.5 shrink-0 text-fg-3 transition-transform duration-150 group-data-[open]/disclosure:rotate-90" />
                            </>
                          }
                        >
                          <div className="flex flex-col gap-3 px-4 pb-4 pl-12">
                            <p className="max-w-prose text-ui text-fg-2">{explained?.output.items[it.key] ?? it.why}</p>
                            {it.steps.length ? (
                              <ul className="list-disc pl-4 text-ui text-fg-2">
                                {it.steps.map((s) => (
                                  <li key={s}>{s}</li>
                                ))}
                              </ul>
                            ) : null}
                            <HowTo slug={slug} item={it} howTo={howTos.get(it.id)?.output} mode={aiMode} canEdit={canEdit} />
                            <EvidenceChips evidence={it.evidence} />
                            <PlanItemRunAction slug={slug} item={it} run={itemRuns[it.id]} canEdit={canEdit} />
                            <div className="flex flex-wrap items-start gap-2">
                              {canEdit ? <PlanStatusActions /> : null}
                              <Link href={`/app/${slug}/plan/${it.id}`} className={buttonClass("ghost", "sm", "ml-auto")}>
                                Open item <IconArrowRight />
                              </Link>
                            </div>
                          </div>
                        </Disclosure>
                      </StatusScope>
                    ))}
                  </ol>
                ) : (
                  <EmptyState kind="all-done" icon={<IconCheck />} title="Nothing to fix" body="The check found nothing worth changing. climbOS checks again when you ask." />
                )}
              </Section>
              {/* Real visitors' numbers (Chrome UX Report) and link ranks (Common Crawl), next to PageSpeed's lab numbers. */}
              <Suspense fallback={null}>
                <SiteVitals slug={slug} workspaceId={ws.id} siteUrl={siteUrl} canEdit={canEdit} />
              </Suspense>
            </div>

            <div className="flex flex-col gap-4">
              <Section card title="Site health" actions={<span className="tnum text-meta text-fg-2">{(audit.stats as { pagesCrawled?: number })?.pagesCrawled ?? 0} pages checked</span>}>
                <div className="flex items-baseline gap-1.5">
                  <span className="figure text-figure">{audit.score ?? 0}</span>
                  <span className="text-meta text-fg-2">/ 100</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-hover" role="img" aria-label={`Site health ${audit.score ?? 0} out of 100`}>
                  <div className="h-full rounded-full bg-leaf" style={{ width: `${audit.score ?? 0}%` }} />
                </div>
                {speed ? (
                  <DetailsList
                    className="border-t border-line pt-2"
                    items={[
                      { label: "Mobile speed", value: speed.performance != null ? <span className="tnum">{speed.performance} / 100</span> : null },
                      { label: "Main content loads", value: speed.lcpMs != null ? <span className="tnum">{(speed.lcpMs / 1000).toFixed(1)} s</span> : null },
                      { label: "Page jumps", value: speed.cls != null ? (speed.cls <= 0.1 ? "Steady" : speed.cls <= 0.25 ? "Some" : "A lot") : null },
                    ]}
                  />
                ) : null}
              </Section>
              <Section card flush title={issues.length ? `${issues.length} ${issues.length === 1 ? "issue" : "issues"} found` : "No issues found"}>
                {issues.length ? (
                  <>
                    <div className="flex flex-wrap gap-1.5 px-4">
                      {SEVERITIES.map((sev) => {
                        const n = issues.filter((i) => i.severity === sev).length;
                        return n ? (
                          <Pill key={sev} tone={sevTone[sev]}>
                            {n} {sevCount[sev]}
                          </Pill>
                        ) : null;
                      })}
                    </div>
                    <ul className="max-h-105 overflow-auto border-t border-line">
                      {issues.map((i) => (
                        <li key={i.code} className="border-b border-line last:border-0">
                          <Disclosure
                            chevron={false}
                            summaryClassName="flex items-start gap-2 rounded-none px-4 py-2.5 hover:bg-hover"
                            summary={
                              <>
                                <span className={`mt-1.5 size-2 shrink-0 rounded-full ${sevDot[i.severity]}`} aria-hidden="true" />
                                <span className="flex min-w-0 flex-1 flex-col">
                                  <span className="text-ui">{i.title}</span>
                                  <span className="text-meta text-fg-2">
                                    {sevLabel[i.severity]}, {i.count === 1 ? "on 1 page" : `on ${i.count} pages`}
                                  </span>
                                </span>
                              </>
                            }
                          >
                            <p className="px-4 pb-3 pl-8 text-meta text-fg-2">{i.howToFix}</p>
                          </Disclosure>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </Section>
            </div>
          </div>
        )}
      </PageBody>
    </>
  );
}
