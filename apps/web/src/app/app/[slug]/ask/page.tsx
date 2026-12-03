import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { MODULE_PATHS, STAGE_LABELS, type AdvisorModule, type FunnelStage } from "@climbos/plan/advisor";
import { setAdviceStatus } from "@/app/advisor-actions";
import { buttonClass, EmptyState, PageBody, Pill, Section } from "@/components/ui";
import { IconArrowRight, IconCheck, IconSpark } from "@/components/icons";
import { aiStatus } from "@/lib/ai";
import { AI_FEATURES } from "@/lib/ai-features";
import { formatDateTime } from "@/lib/format";
import { mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { RefineForm } from "./ask-forms";
import { AssistantFull } from "@/components/assistant/full";
import { runDisplay, type RunStatus } from "@climbos/runs/display";
import { MakeItHappenButton } from "../runs/make-it-happen";
import { AdviceActions, AdviceStatusTag } from "../plan/advice-status";
import { StatusScope } from "../plan/status-scope";
import { BILLING_HIDDEN } from "@/lib/billing-hidden";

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
    <Suspense fallback={<PageSkeleton tiles={0} rows={3} title="Ask climbOS" label="Loading your questions and answers" />}>
      <AskContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const IMPACT_TONE = { high: "good", medium: "info", low: "neutral" } as const;
const EFFORT_LABEL = { small: "Small effort", medium: "Medium effort", large: "Large effort" } as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REC_COLUMNS = "id, question_id, position, title, why, steps, impact, effort, module, playbook_key, evidence, needs_approval, status, replaced_by, playbook_runs(id, status, created_at)";

type RecWithRuns = Rec & { playbook_runs: { id: string; status: RunStatus; created_at: string }[] | null };

async function AskContent({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: SP }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const canEdit = ws.role !== "viewer";
  const asked = sp.q && UUID.test(sp.q) ? sp.q : null;
  const recsFor = (questionId: string) =>
    supabase
      .from("advisor_recommendations")
      .select(REC_COLUMNS)
      .eq("workspace_id", ws.id)
      .eq("question_id", questionId)
      .order("position")
      .order("created_at", { referencedTable: "playbook_runs", ascending: false });
  // One round: AI access (only editors can ask), the question history, and the
  // recommendations of the question in the link (their runs embedded).
  const [ai, historyRes, askedRes] = await Promise.all([
    canEdit ? aiStatus(supabase, ws.id) : Promise.resolve(null),
    supabase.from("advisor_questions").select("id, question, stage, follow_ups, answers, parent_id, created_at").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(30),
    asked ? recsFor(asked) : Promise.resolve(null),
  ]);
  const questions = mustRows(historyRes, "your questions") as Question[];
  const linked = asked ? (questions.find((q) => q.id === asked) ?? null) : null;
  const current = linked ?? questions[0] ?? null;
  // Without a question in the link, the newest one's recommendations are a second read.
  const recs = (current ? mustRows(linked && askedRes ? askedRes : await recsFor(current.id), "the recommendations") : []) as unknown as RecWithRuns[];
  const refined = current ? questions.some((q) => q.parent_id === current.id) : false;

  const own = ai?.access.kind === "own";
  const cost = (feature: "advisor_ask" | "advisor_refine") => {
    if (!ai) return "";
    const n = AI_FEATURES[feature].credits;
    // The Mac app shows no prices or balances (lib/billing-hidden.ts).
    if (BILLING_HIDDEN) return own ? "Uses your own AI key" : "";
    return own ? "Uses your own AI key, no credits" : `${n} ${n === 1 ? "credit" : "credits"}, ${ai.balance.toLocaleString("en-GB")} left`;
  };
  const off = !ai
    ? null
    : ai.access.kind === "off"
      ? "Recommendations aren't available yet. We're finishing this on our side."
      : !own && ai.balance < AI_FEATURES.advisor_ask.credits
        ? BILLING_HIDDEN
          ? "This workspace's AI allowance is used up. Ask an Owner or Admin."
          : "Not enough credits. Ask the climbOS team to add some."
        : null;
  const base = `/app/${slug}`;
  const rail = questions.length > 0;

  return (
    <>
      <PageHeader title="Ask climbOS" description="Ask, or tell climbOS what to do. Earlier answers stay below." />
      <PageBody width="dashboard">
        <div className={`grid items-start gap-section ${rail ? "lg:grid-cols-[minmax(0,1fr)_320px]" : ""}`}>
          <div className="flex min-w-0 flex-col gap-section">
            {/* The assistant at full size; its ask_advisor tool asks the advisor below (saved here as before). */}
            <AssistantFull slug={slug} />

            {current ? (
              <section className="flex flex-col gap-3" aria-labelledby="answer">
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-meta text-fg-2">
                    <span>{formatDateTime(current.created_at)}</span>
                    {current.parent_id ? <Pill>Refined</Pill> : null}
                    {current.stage ? <Pill>{STAGE_LABELS[current.stage]}</Pill> : null}
                  </div>
                  <h2 id="answer" className="text-title">
                    &ldquo;{current.question}&rdquo;
                  </h2>
                  {current.answers.length ? <p className="text-meta text-fg-2">Your answers: {current.answers.join("; ")}</p> : null}
                </div>

                {recs.length ? (
                  <ol className="flex flex-col gap-3">
                    {recs.map((r) => {
                      const area = MODULE_PATHS[r.module as AdvisorModule];
                      const run = r.playbook_runs?.[0];
                      const live = run && run.status !== "undone" && run.status !== "cancelled" ? run : null;
                      return (
                        <li key={r.id}>
                          <StatusScope
                            as="section"
                            action={setAdviceStatus}
                            status={r.status}
                            fields={{ slug, rec: r.id }}
                            className="flex flex-col gap-3 rounded-card border border-line bg-surface p-4 data-[status=dismissed]:bg-surface-2"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <h3 className="flex min-w-0 items-baseline gap-2 text-section-title">
                                <span className="tnum text-fg-2">{r.position}.</span>
                                <span className="in-data-[status=done]:line-through in-data-[status=done]:decoration-fg-3">{r.title}</span>
                              </h3>
                              <span className="flex flex-wrap gap-1.5">
                                <Pill tone={IMPACT_TONE[r.impact]}>{r.impact === "high" ? "High impact" : r.impact === "medium" ? "Medium impact" : "Lower impact"}</Pill>
                                <Pill>{EFFORT_LABEL[r.effort]}</Pill>
                                <AdviceStatusTag fallback={r.replaced_by ? <Pill>Replaced by a newer answer</Pill> : null} />
                              </span>
                            </div>
                            <p className="max-w-prose text-body text-fg-2">{r.why}</p>
                            {r.evidence.length ? (
                              <div className="flex flex-col gap-1 rounded-chip bg-surface-2 px-3 py-2">
                                <p className="text-meta font-medium text-fg-2">Based on your data</p>
                                <ul className="flex flex-col gap-0.5">
                                  {r.evidence.map((e, i) => (
                                    <li key={i} className="text-meta text-fg-2">
                                      <span className="font-medium text-fg">{e.label}:</span> {e.detail}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}
                            <ol className="flex list-decimal flex-col gap-1 pl-5 text-ui">
                              {r.steps.map((s, i) => (
                                <li key={i}>{s}</li>
                              ))}
                            </ol>
                            <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                              {live ? (
                                <Link href={`${base}/runs/${live.id}`} className={buttonClass("primary", "sm")}>
                                  {runDisplay({ status: live.status }).label}
                                </Link>
                              ) : canEdit && r.status !== "dismissed" && r.status !== "done" ? (
                                <MakeItHappenButton slug={slug} rec={r.id} size="sm" />
                              ) : null}
                              {canEdit ? <AdviceActions full /> : null}
                              {area ? (
                                <Link href={`${base}/${area.path}`} className={buttonClass("ghost", "sm", "ml-auto")}>
                                  Open {area.label} <IconArrowRight />
                                </Link>
                              ) : null}
                            </div>
                            {r.needs_approval ? <p className="text-meta text-fg-2">Anything that sends or spends waits in Approvals for your yes.</p> : null}
                          </StatusScope>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <Section card>
                    <EmptyState kind="all-done" icon={<IconCheck />} title="No recommendations for this one" body="climbOS didn't find a playbook that fits. Try asking it another way." />
                  </Section>
                )}

                {canEdit && current.follow_ups.length && !refined ? (
                  <Section card title="A few questions to sharpen this" description="Answer what you can. climbOS keeps the advice above and refines it.">
                    <RefineForm slug={slug} parent={current.id} questions={current.follow_ups} cost={cost("advisor_refine")} disabled={off} />
                  </Section>
                ) : null}
              </section>
            ) : !canEdit ? (
              <Section card>
                <EmptyState icon={<IconSpark />} title="No questions yet" body="Anyone on the team can ask climbOS what to do next. Their questions and answers show here." />
              </Section>
            ) : null}
          </div>

          {rail ? (
            <aside className="flex flex-col gap-2" aria-labelledby="your-questions">
              <h2 id="your-questions" className="text-section-title">
                Your questions
              </h2>
              <ul className="flex flex-col gap-0.5">
                {questions.map((q) => (
                  <li key={q.id}>
                    <Link
                      href={`${base}/ask?q=${q.id}`}
                      aria-current={q.id === current?.id ? "page" : undefined}
                      className="flex flex-col gap-0.5 rounded-control px-2.5 py-2 text-ui hover:bg-hover aria-[current=page]:bg-hover"
                    >
                      <span className="line-clamp-2">
                        {q.parent_id ? <span className="text-fg-2">Refined: </span> : null}
                        {q.question}
                      </span>
                      <span className="text-meta text-fg-2">{formatDateTime(q.created_at)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </aside>
          ) : null}
        </div>
      </PageBody>
    </>
  );
}
