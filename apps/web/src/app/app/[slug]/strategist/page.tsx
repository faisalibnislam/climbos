import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { buildBrief, type BriefFact } from "@climbos/plan/ai";
import type { BriefOutput } from "@/app/ai-actions";
import { Card, EmptyState, Eyebrow, Pill, Tooltip } from "@/components/ui";
import { IconArrowRight, IconSpark } from "@/components/icons";
import { aiStatus, latestRun } from "@/lib/ai";
import { formatDateTime } from "@/lib/format";
import { loadBriefInput, MODULE_LABELS } from "@/lib/strategist";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { AiButton } from "../ai-button";
import { PageHeader, PageSkeleton } from "../page-header";

export const metadata: Metadata = { title: "Strategist" };
export const maxDuration = 60;

export default function StrategistPage({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <StrategistContent params={params} />
    </Suspense>
  );
}

const weekLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });

async function StrategistContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const canEdit = ws.role !== "viewer";
  const input = await loadBriefInput(supabase, ws.id);
  const brief = buildBrief(input);
  const [ai, written] = await Promise.all([aiStatus(supabase, ws.id), latestRun<BriefOutput>(supabase, ws.id, "strategist_brief", brief.weekOf)]);
  const base = `/app/${slug}`;

  return (
    <>
      <PageHeader
        title="Strategist"
        subtitle={`Your weekly brief for the week of ${weekLabel(brief.weekOf)}: what changed, and what to do next.`}
      />
      <div className="grid gap-6 p-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex flex-col gap-6">
          <Card className="flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-[13px] font-medium">This week in brief</h2>
              {written ? <span className="text-xs text-fg-3">Written {formatDateTime(written.created_at)}</span> : null}
            </div>
            {written ? (
              <>
                <ul className="flex flex-col gap-2.5">
                  {written.output.points.map((p, i) => (
                    <li key={i} className="flex flex-col gap-1">
                      <p className="text-[13px] leading-relaxed">{p.text.replace(/\s*\[?\bF\d+\b\]?/g, "").trim()}</p>
                      <span className="flex flex-wrap gap-1">
                        {p.factIds.map((id) => <FactChip key={id} fact={written.output.brief.facts.find((f) => f.id === id)} />)}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="text-[11px] text-fg-3">AI picked what matters most this week; climbOS wrote each point from the cited numbers, so nothing in it is made up.</p>
              </>
            ) : (
              <p className="text-[13px] text-fg-2">
                {brief.facts.length
                  ? ai.access.kind === "off"
                    ? "The numbers and next steps below are worked out by climbOS from your own data."
                    : "The numbers and next steps below are worked out by climbOS. The AI can turn them into a short written brief."
                  : "There are no numbers yet. Run an audit on the growth plan, or connect your website stats in Measure."}
              </p>
            )}
            {canEdit && brief.facts.length ? (
              <AiButton slug={slug} feature="strategist_brief" mode={ai.access.kind} label={written ? "Write it again" : "Write this week's brief"} pendingLabel="Writing…" variant={written ? "secondary" : "primary"} />
            ) : null}
          </Card>

          <section className="flex flex-col gap-3">
            <Eyebrow>Recommended next actions</Eyebrow>
            {brief.actions.length ? (
              <Card className="overflow-hidden">
                <ul>
                  {brief.actions.map((a) => (
                    <li key={a.key} className="border-b border-line last:border-0">
                      <Link href={`${base}/${a.path}`} className="flex items-center gap-3 px-4 py-3 hover:bg-hover">
                        <div className="min-w-0 flex-1">
                          <p className="text-[13px] font-medium">{a.title}</p>
                          <p className="text-xs text-fg-3">{a.why}</p>
                          {a.factIds.length ? (
                            <span className="mt-1 flex flex-wrap gap-1">{a.factIds.map((id) => <FactChip key={id} fact={brief.facts.find((f) => f.id === id)} />)}</span>
                          ) : null}
                        </div>
                        <Pill>{MODULE_LABELS[a.module]}</Pill>
                        <IconArrowRight className="text-fg-3" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : (
              <EmptyState icon={<IconSpark />} title="Nothing needs you this week" body="Your plan, experiments and feedback have nothing waiting. Check back after your next sync." />
            )}
            <p className="text-xs text-fg-3">Anything that changes your site, sends messages or spends money still waits in Approvals.</p>
          </section>
        </div>

        <div className="flex flex-col gap-4">
          <Card className="overflow-hidden">
            <p className="border-b border-line px-4 py-2.5 text-xs font-medium text-fg-2">The numbers <span className="tnum text-fg-3">{brief.facts.length}</span></p>
            {brief.facts.length ? (
              <ul>
                {brief.facts.map((f) => (
                  <li key={f.id} className="flex flex-col gap-0.5 border-b border-line px-4 py-2.5 last:border-0">
                    <span className="flex items-baseline gap-2">
                      <span className="min-w-0 flex-1 truncate text-[13px]">{f.label}</span>
                      <span className="figure text-[13px]">{f.value}</span>
                    </span>
                    <span className="text-xs text-fg-3">{f.detail}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-3 text-[13px] text-fg-3">No numbers yet.</p>
            )}
          </Card>
          {ai.access.kind === "off" ? null : (
          <Card className="flex flex-col gap-1 p-4 text-xs text-fg-3">
            <p className="font-medium text-fg-2">AI use today</p>
            <p>
              {ai.usedToday.toLocaleString("en-GB")} of {ai.cap.toLocaleString("en-GB")} credits&apos; worth · {ai.balance.toLocaleString("en-GB")} credits left
            </p>
            <p>{ai.access.kind === "own" ? `Runs on your own ${ai.access.label} key, so no credits are used.` : ai.access.kind === "included" ? "AI is included and paid with credits." : null}</p>
          </Card>
          )}
        </div>
      </div>
    </>
  );
}

function FactChip({ fact }: { fact?: BriefFact }) {
  return (
    <Tooltip content={fact?.detail}>
      <span className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-fg-2">
        {fact ? `${fact.label}: ${fact.value}` : "A number from this week"}
      </span>
    </Tooltip>
  );
}
