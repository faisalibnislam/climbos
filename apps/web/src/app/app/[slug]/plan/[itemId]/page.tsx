import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Banner, DetailsList, PageBody, Pill, Section } from "@/components/ui";
import { IconSpark } from "@/components/icons";
import type { HowToOutput, PlanExplainOutput } from "@/app/ai-actions";
import { setPlanItemStatus } from "@/app/audit-actions";
import { aiStatus, latestRun, type LatestRun } from "@/lib/ai";
import { must } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../../page-header";
import { HowTo, PLAN_ITEM_COLUMNS, confidenceLabel, effortLabel, impactText, type Item } from "../plan-item-parts";
import { PlanStatusActions, PlanStatusTag } from "../plan-status";
import { StatusScope } from "../status-scope";
import { loadPlanItemRuns, PlanItemRunAction, PlanItemRunTag } from "../plan-item-run";
import { BILLING_HIDDEN } from "@/lib/billing-hidden";

export const metadata: Metadata = { title: "Plan item" };
export const maxDuration = 60;

export default function PlanItemPage({ params }: { params: Promise<{ slug: string; itemId: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={4} />}>
      <PlanItemContent params={params} />
    </Suspense>
  );
}

const REWORDINGS = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVIDENCE_KIND: Record<string, string> = { issue: "Website check", pagespeed: "Speed check", profile: "Business profile" };
const MODULE_LABEL: Record<string, string> = { seo: "Search", cro: "Conversions", leads: "Leads", content: "Content", local: "Local" };

async function PlanItemContent({ params }: { params: Promise<{ slug: string; itemId: string }> }) {
  const { slug, itemId } = await params;
  if (!UUID.test(itemId)) notFound();
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const canEdit = ws.role !== "viewer";
  // One round: the item with its audit embedded, the newest audit, AI access, the item's
  // how-to, and the newest plan rewordings (one of them is almost always for this item's audit).
  const [itemRes, latestRes, ai, howTo, rewordings] = await Promise.all([
    supabase.from("plan_items").select(`${PLAN_ITEM_COLUMNS}, site_audits(id, url, finished_at)`).eq("workspace_id", ws.id).eq("id", itemId).maybeSingle(),
    supabase.from("site_audits").select("id").eq("workspace_id", ws.id).order("started_at", { ascending: false }).limit(1).maybeSingle(),
    canEdit ? aiStatus(supabase, ws.id) : Promise.resolve(null),
    latestRun<HowToOutput>(supabase, ws.id, "plan_howto", itemId),
    supabase
      .from("ai_runs")
      .select("target, output, created_at, model, own_key")
      .eq("workspace_id", ws.id)
      .eq("feature", "plan_explain")
      .eq("status", "succeeded")
      .order("created_at", { ascending: false })
      .limit(REWORDINGS),
  ]);
  const row = must(itemRes, "this plan item");
  if (!row) notFound();
  const it = row as unknown as Item & { site_audits: { id: string; url: string; finished_at: string | null } | null };
  const latest = must(latestRes, "your growth plan");
  // Only when this item's audit is older than the newest rewordings is there a second read.
  const recent = (rewordings.data ?? []) as (LatestRun<PlanExplainOutput> & { target: string | null })[];
  const explained =
    recent.find((r) => r.target === it.audit_id) ??
    (recent.length < REWORDINGS ? null : await latestRun<PlanExplainOutput>(supabase, ws.id, "plan_explain", it.audit_id));
  const audit = it.site_audits;
  const aiMode = ai?.access.kind ?? "off";
  const outdated = latest && latest.id !== it.audit_id;
  const why = explained?.output.items[it.key] ?? it.why;
  const runs = await loadPlanItemRuns(supabase, ws.id, [it.id]);

  return (
    <StatusScope action={setPlanItemStatus} status={it.status} fields={{ id: it.id }}>
      <PageHeader
        breadcrumb={[{ label: "Growth plan", href: `/app/${slug}/plan` }, { label: `Item ${it.rank}` }]}
        title={it.title}
        tags={
          <>
            <PlanStatusTag />
            <PlanItemRunTag run={runs[it.id]} />
          </>
        }
        description={impactText(it)}
      />
      <PageBody width="dashboard">
        {outdated ? <Banner tone="warn">This item is from an older check. The current plan may differ.</Banner> : null}
        {canEdit && aiMode === "off" ? (
          <Banner icon={<IconSpark />} action={<Pill>Coming soon</Pill>}>
            Step-by-step help for this item, written from its evidence.
          </Banner>
        ) : null}
        <div className="grid items-start gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex min-w-0 flex-col gap-section">
            {canEdit || runs[it.id] ? (
              <Section card title="Make it happen" description="See the plan and its cost first, then press Start.">
                <PlanItemRunAction slug={slug} item={it} run={runs[it.id]} canEdit={canEdit} size="md" />
              </Section>
            ) : null}
            <Section card title="Why it matters">
              <p className="max-w-prose text-body text-fg-2">{why}</p>
              {explained?.output.items[it.key] ? <p className="text-meta text-fg-2">Reworded by AI from the check. Numbers and evidence are unchanged.</p> : null}
              {it.steps.length ? (
                <div className="flex flex-col gap-1 border-t border-line pt-3">
                  <h3 className="text-ui font-medium">What to do</h3>
                  <ul className="list-disc pl-4 text-ui text-fg-2">
                    {it.steps.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <HowTo slug={slug} item={it} howTo={howTo?.output} mode={aiMode} canEdit={canEdit} />
              {canEdit ? (
                <div className="border-t border-line pt-3">
                  <PlanStatusActions />
                </div>
              ) : null}
            </Section>

            <Section card flush title="Evidence" description={`${it.evidence.length} ${it.evidence.length === 1 ? "finding" : "findings"} behind this item`}>
              <ul className="border-t border-line">
                {it.evidence.map((e, i) => (
                  <li key={i} className="flex flex-col gap-1.5 border-b border-line px-4 py-3 last:border-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Pill tone="info">{EVIDENCE_KIND[e.kind] ?? "Finding"}</Pill>
                      <span className="text-ui">{e.detail}</span>
                    </div>
                    {e.pages?.length ? (
                      <ul className="flex flex-col gap-0.5 pl-1">
                        {e.pages.slice(0, 25).map((p) => (
                          <li key={p} className="truncate font-mono text-code text-fg-2">
                            <a href={p} target="_blank" rel="noreferrer" className="hover:text-fg hover:underline">
                              {p}
                            </a>
                          </li>
                        ))}
                        {e.pages.length > 25 ? <li className="text-meta text-fg-2">and {e.pages.length - 25} more</li> : null}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Section>
          </div>

          <Section card title="Details">
            <DetailsList
              items={[
                { label: "Rank", value: <span className="tnum">{it.rank}</span> },
                { label: "Area", value: MODULE_LABEL[it.module] ?? "Other" },
                { label: "Likely impact", value: impactText(it) },
                { label: "Effort", value: effortLabel[it.effort] },
                { label: "Confidence", value: confidenceLabel[it.confidence] },
                ...(BILLING_HIDDEN ? [] : [{ label: "If climbOS does it", value: it.cost_credits ? <span className="tnum">{it.cost_credits} credits</span> : "Free" }]),
                ...(it.needs_approval ? [{ label: "Approval", value: "Waits for your yes" }] : []),
                ...(audit ? [{ label: "Checked site", value: <span className="font-mono text-code">{audit.url.replace(/^https?:\/\//, "")}</span> }] : []),
              ]}
            />
          </Section>
        </div>
      </PageBody>
    </StatusScope>
  );
}
