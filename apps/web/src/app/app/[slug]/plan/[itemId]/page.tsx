import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card, Pill } from "@/components/ui";
import type { HowToOutput, PlanExplainOutput } from "@/app/ai-actions";
import { aiStatus, latestRun } from "@/lib/ai";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { HowTo, StatusActions, StatusPill, effortLabel, impactText, type Item } from "../plan-item-parts";

export const metadata: Metadata = { title: "Plan item" };
export const maxDuration = 60;

export default function PlanItemPage({ params }: { params: Promise<{ slug: string; itemId: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PlanItemContent params={params} />
    </Suspense>
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVIDENCE_KIND: Record<string, string> = { issue: "Audit finding", pagespeed: "PageSpeed", profile: "Business profile" };
const MODULE_LABEL: Record<string, string> = { seo: "Search", cro: "Conversions", leads: "Leads", content: "Content", local: "Local" };

async function PlanItemContent({ params }: { params: Promise<{ slug: string; itemId: string }> }) {
  const { slug, itemId } = await params;
  if (!UUID.test(itemId)) notFound();
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const { data } = await supabase.from("plan_items").select("*").eq("workspace_id", ws.id).eq("id", itemId).maybeSingle();
  if (!data) notFound();
  const it = data as Item;
  const canEdit = ws.role !== "viewer";
  const [{ data: audit }, ai, explained, howTo] = await Promise.all([
    supabase.from("site_audits").select("id, url, finished_at").eq("id", it.audit_id).maybeSingle(),
    aiStatus(supabase, ws.id),
    latestRun<PlanExplainOutput>(supabase, ws.id, "plan_explain", it.audit_id),
    latestRun<HowToOutput>(supabase, ws.id, "plan_howto", it.id),
  ]);
  const { data: latest } = await supabase.from("site_audits").select("id").eq("workspace_id", ws.id).order("started_at", { ascending: false }).limit(1).maybeSingle();
  const outdated = latest && latest.id !== it.audit_id;
  const why = explained?.output.items[it.key] ?? it.why;

  return (
    <div className="grid gap-6 p-6 lg:grid-cols-[1fr_300px]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-1">
          <Link href={`/app/${slug}/plan`} className="w-fit text-xs text-fg-3 hover:text-fg">Growth plan /</Link>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg">{it.title}</h2>
            <StatusPill status={it.status} />
          </div>
          {outdated ? <p className="text-xs text-amber">This item is from an older audit. The current plan may differ.</p> : null}
        </div>

        <Card className="flex flex-col gap-3 p-4">
          <p className="text-[13px] text-fg-2">{why}</p>
          {explained?.output.items[it.key] ? <p className="text-[11px] text-fg-3">Reworded by AI from the audit. Numbers and evidence are unchanged.</p> : null}
          {it.steps.length ? (
            <div className="flex flex-col gap-1">
              <p className="text-xs font-medium">What to do</p>
              <ul className="list-disc pl-4 text-[13px] text-fg-2">{it.steps.map((s) => <li key={s}>{s}</li>)}</ul>
            </div>
          ) : null}
          <HowTo slug={slug} item={it} howTo={howTo?.output} mode={ai.access.kind} canEdit={canEdit} />
          {canEdit ? <StatusActions item={it} /> : null}
        </Card>

        <Card className="overflow-hidden">
          <p className="border-b border-line px-4 py-2.5 text-xs font-medium text-fg-2">Evidence <span className="tnum text-fg-3">{it.evidence.length}</span></p>
          <ul>
            {it.evidence.map((e, i) => (
              <li key={i} className="flex flex-col gap-1.5 border-b border-line px-4 py-3 last:border-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Pill tone="info">{EVIDENCE_KIND[e.kind] ?? e.kind}</Pill>
                  <span className="text-[13px]">{e.detail}</span>
                </div>
                {e.pages?.length ? (
                  <ul className="flex flex-col gap-0.5 pl-1">
                    {e.pages.slice(0, 25).map((p) => (
                      <li key={p} className="truncate font-mono text-xs text-fg-3">
                        <a href={p} target="_blank" rel="noreferrer" className="hover:text-fg hover:underline">{p}</a>
                      </li>
                    ))}
                    {e.pages.length > 25 ? <li className="text-xs text-fg-3">and {e.pages.length - 25} more</li> : null}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="flex flex-col gap-4">
        <Card className="flex flex-col gap-3 p-4">
          <Row label="Rank" value={`#${it.rank}`} />
          <Row label="Area" value={MODULE_LABEL[it.module] ?? it.module} />
          <Row label="Likely impact" value={impactText(it)} />
          <Row label="Effort" value={effortLabel[it.effort]} />
          <Row label="Confidence" value={it.confidence} />
          <Row label="Cost if climbOS does it" value={it.cost_credits ? `${it.cost_credits} credits` : "Free"} />
          {it.needs_approval ? <Row label="Approval" value="Needs your approval before anything changes" /> : null}
          {audit ? <Row label="From the audit of" value={audit.url} /> : null}
        </Card>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[11px] text-fg-3">{label}</span>
      <span className="break-words text-[13px]">{value}</span>
    </div>
  );
}
