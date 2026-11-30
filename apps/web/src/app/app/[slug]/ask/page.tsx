import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { MODULE_PATHS, STAGE_LABELS, type AdvisorModule, type FunnelStage } from "@climbos/plan/advisor";
import { setAdviceStatus } from "@/app/advisor-actions";
import { Card, EmptyState } from "@/components/ui";
import { IconArrowRight, IconCheck, IconSpark } from "@/components/icons";
import { aiStatus } from "@/lib/ai";
import { AI_FEATURES } from "@/lib/ai-features";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { AskForm, RefineForm } from "./ask-forms";
import { runDisplay, type RunStatus } from "@climbos/runs/display";
import { MakeItHappenButton } from "../runs/make-it-happen";
import { StatusTag } from "../runs/status-tag";

export const metadata: Metadata = { title: "Ask climbOS" };
export const maxDuration = 60;

type SP = Promise<{ q?: string }>;

type Rec = {
  id: string;
  question_id: string;
  position: number;
  title: string;
  why: string;
  steps: string[];
  impact: "high" | "medium" | "low";
  effort: "small" | "medium" | "large";
  module: string;
  playbook_key: string | null;
  evidence: { label: string; detail: string }[];
  needs_approval: boolean;
  status: "new" | "planned" | "done" | "dismissed";
  replaced_by: string | null;
};

type Question = { id: string; question: string; stage: FunnelStage | null; follow_ups: string[]; answers: string[]; parent_id: string | null; created_at: string };

export default function AskPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: SP }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AskContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const IMPACT_TONE = { high: "good", medium: "info", low: "neutral" } as const;
const EFFORT_LABEL = { small: "Small effort", medium: "Medium effort", large: "Large effort" } as const;

async function AskContent({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: SP }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const canEdit = ws.role !== "viewer";
  const [ai, { data: history }] = await Promise.all([
    aiStatus(supabase, ws.id),
    supabase.from("advisor_questions").select("id, question, stage, follow_ups, answers, parent_id, created_at").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(30),
  ]);
  const questions = (history ?? []) as Question[];
  const current = (sp.q && questions.find((q) => q.id === sp.q)) || questions[0] || null;
  const { data: recRows } = current
    ? await supabase.from("advisor_recommendations").select("id, question_id, position, title, why, steps, impact, effort, module, playbook_key, evidence, needs_approval, status, replaced_by").eq("question_id", current.id).order("position")
    : { data: [] };
  const recs = (recRows ?? []) as Rec[];
  const { data: runRows } = recs.length
    ? await supabase.from("playbook_runs").select("id, recommendation_id, status").in("recommendation_id", recs.map((r) => r.id)).order("created_at", { ascending: false })
    : { data: [] };
  const runOf = new Map<string, { id: string; status: RunStatus }>();
  for (const r of (runRows ?? []) as { id: string; recommendation_id: string; status: RunStatus }[]) if (!runOf.has(r.recommendation_id)) runOf.set(r.recommendation_id, r);
  const refined = current ? questions.some((q) => q.parent_id === current.id) : false;

  const own = ai.access.kind === "own";
  const cost = (feature: "advisor_ask" | "advisor_refine") => {
    const n = AI_FEATURES[feature].credits;
    return own ? "Uses your own AI key · no credits" : `${n} ${n === 1 ? "credit" : "credits"} · ${ai.balance.toLocaleString("en-GB")} left`;
  };
  const off = ai.access.kind === "off" ? "AI isn't set up for this workspace yet." : !own && ai.balance < AI_FEATURES.advisor_ask.credits ? "Not enough credits. Ask the climbOS team to add some." : null;
  const base = `/app/${slug}`;

  return (
    <>
      <PageHeader title="Ask climbOS" subtitle="Describe what's holding your business back. climbOS reads your own numbers and website audit, picks proven playbooks, and recommends what to do, with the steps." />
      <div className="grid gap-6 p-6 xl:grid-cols-[minmax(0,1fr)_300px]">
        <div className="flex min-w-0 flex-col gap-6">
          {canEdit ? (
            <Card className="p-4">
              <AskForm slug={slug} cost={cost("advisor_ask")} disabled={off} />
            </Card>
          ) : null}

          {current ? (
            <section className="flex flex-col gap-3" aria-labelledby="answer">
              <div className="flex flex-col gap-1">
                <p className="text-xs text-fg-2">
                  {current.parent_id ? "Refined answer · " : ""}
                  {formatDateTime(current.created_at)}
                  {current.stage ? ` · ${STAGE_LABELS[current.stage]}` : ""}
                </p>
                <h2 id="answer" className="text-[17px] leading-snug">
                  &ldquo;{current.question}&rdquo;
                </h2>
                {current.answers.length ? <p className="text-xs text-fg-2">Your answers: {current.answers.join(" · ")}</p> : null}
              </div>

              <ol className="flex flex-col gap-3">
                {recs.map((r) => {
                  const area = MODULE_PATHS[r.module as AdvisorModule];
                  const done = r.status === "done";
                  const dismissed = r.status === "dismissed";
                  return (
                    <li key={r.id}>
                      <Card className={`flex flex-col gap-3 p-4 ${dismissed ? "opacity-60" : ""}`}>
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <h3 className="flex min-w-0 items-baseline gap-2 text-[15px]">
                            <span className="tnum text-fg-2">{r.position}.</span>
                            <span className={done ? "line-through decoration-fg-3" : ""}>{r.title}</span>
                          </h3>
                          <span className="flex flex-wrap gap-1.5">
                            <StatusTag tone={IMPACT_TONE[r.impact]}>{r.impact === "high" ? "High impact" : r.impact === "medium" ? "Medium impact" : "Lower impact"}</StatusTag>
                            <StatusTag>{EFFORT_LABEL[r.effort]}</StatusTag>
                            {r.status === "planned" ? <StatusTag tone="good">In your plan</StatusTag> : done ? <StatusTag tone="good">Done</StatusTag> : r.replaced_by ? <StatusTag>Replaced by a newer answer</StatusTag> : null}
                          </span>
                        </div>
                        <p className="text-[13px] leading-relaxed text-fg-2">{r.why}</p>
                        {r.evidence.length ? (
                          <div className="flex flex-col gap-1 rounded-[8px] bg-surface-2 px-3 py-2">
                            <p className="text-xs font-medium text-fg-2">Based on your data</p>
                            <ul className="flex flex-col gap-0.5">
                              {r.evidence.map((e, i) => (
                                <li key={i} className="text-xs text-fg-2">
                                  <span className="font-medium text-fg">{e.label}:</span> {e.detail}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                        <ol className="flex list-decimal flex-col gap-1 pl-5 text-[13px]">
                          {r.steps.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ol>
                        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                          {(() => {
                            const run = runOf.get(r.id);
                            const live = run && run.status !== "undone" && run.status !== "cancelled" ? run : null;
                            if (live) {
                              const d = runDisplay({ status: live.status });
                              return (
                                <Link href={`${base}/runs/${live.id}`} className="inline-flex h-7 items-center gap-1.5 rounded-[8px] bg-lime px-2.5 text-[13px] font-medium text-lime-ink hover:bg-lime-hover">
                                  {d.label} <IconArrowRight />
                                </Link>
                              );
                            }
                            return canEdit && !dismissed && !done ? <MakeItHappenButton slug={slug} rec={r.id} size="sm" /> : null;
                          })()}
                          {canEdit && r.status === "new" ? (
                            <StatusButton slug={slug} rec={r.id} status="planned">
                              Add to my plan
                            </StatusButton>
                          ) : null}
                          {canEdit && (r.status === "new" || r.status === "planned") ? (
                            <StatusButton slug={slug} rec={r.id} status="done">
                              <IconCheck /> Done
                            </StatusButton>
                          ) : null}
                          {canEdit && r.status === "new" ? (
                            <StatusButton slug={slug} rec={r.id} status="dismissed">
                              Not for us
                            </StatusButton>
                          ) : null}
                          {canEdit && (dismissed || done) ? (
                            <StatusButton slug={slug} rec={r.id} status="new">
                              Undo
                            </StatusButton>
                          ) : null}
                          {area ? (
                            <Link href={`${base}/${area.path}`} className="ml-auto inline-flex items-center gap-1 text-[13px] text-sage hover:underline">
                              Open {area.label} <IconArrowRight />
                            </Link>
                          ) : null}
                        </div>
                        {r.needs_approval ? (
                          <p className="text-xs text-fg-2">Anything that sends messages or spends money waits in Approvals until you say yes.</p>
                        ) : null}
                      </Card>
                    </li>
                  );
                })}
              </ol>

              {canEdit && current.follow_ups.length && !refined ? (
                <Card className="flex flex-col gap-3 p-4">
                  <div>
                    <h3 className="text-[14px]">A few questions to sharpen this</h3>
                    <p className="text-xs text-fg-2">Answer what you can. climbOS keeps the advice above and refines it.</p>
                  </div>
                  <RefineForm slug={slug} parent={current.id} questions={current.follow_ups} cost={cost("advisor_refine")} />
                </Card>
              ) : null}
            </section>
          ) : (
            <Card>
              <EmptyState
                icon={<IconSpark />}
                title="Ask your first question"
                body="Tell climbOS what you'd like to change, like more bookings or fewer cancellations. You'll get up to five recommendations based on your own numbers."
              />
            </Card>
          )}
        </div>

        <aside className="flex flex-col gap-3">
          <h2 className="text-[13px] font-medium">Your questions</h2>
          {questions.length ? (
            <ul className="flex flex-col gap-1">
              {questions.map((q) => (
                <li key={q.id}>
                  <Link
                    href={`${base}/ask?q=${q.id}`}
                    className={`flex flex-col gap-0.5 rounded-[8px] px-2.5 py-2 text-[13px] hover:bg-hover ${q.id === current?.id ? "bg-hover" : ""}`}
                  >
                    <span className="line-clamp-2">{q.parent_id ? "↳ " : ""}{q.question}</span>
                    <span className="text-xs text-fg-2">{formatDateTime(q.created_at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-fg-2">Questions you ask appear here.</p>
          )}
        </aside>
      </div>
    </>
  );
}

function StatusButton({ slug, rec, status, primary, children }: { slug: string; rec: string; status: string; primary?: boolean; children: React.ReactNode }) {
  return (
    <form action={setAdviceStatus}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="rec" value={rec} />
      <input type="hidden" name="status" value={status} />
      <button
        type="submit"
        className={`inline-flex h-7 items-center gap-1.5 rounded-[8px] px-2.5 text-[13px] font-medium ${primary ? "bg-lime text-lime-ink hover:bg-lime-hover" : "border border-line-2 bg-surface text-fg hover:bg-surface-2"}`}
      >
        {children}
      </button>
    </form>
  );
}
