// Desktop twin of advisor-actions.ts (docs/stage4-conversion.md, "Actions").
// Ask climbOS: the window gathers what the advisor reads (row-level
// security, as on the server), the engine runs the model and records the run
// (lib/ai-run-desktop.ts), and save_advisor_answer stores the checked answer
// against that run, once. Changing a recommendation's status runs as is.
import { redirect } from "next/navigation";
import { MAX_QUESTION_CHARS, type AdvisorAnswer, type AdvisorInput } from "@climbos/plan/advisor";
import { runAiTask } from "@/lib/ai-run-desktop";
import { sha256Hex } from "@/lib/sha256";
import { loadBriefInput, toBusinessProfile } from "@/lib/strategist";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

export const DESKTOP_AS_IS = ["setAdviceStatus"] as const;

// profile: the v2 business profile, read first by toBusinessProfile (lib/strategist.ts).
const PROFILE_COLUMNS = "website_url, business_model, offerings, customers, locations, channels, goal, profile";
const text = (fd: FormData, k: string, max: number) => String(fd.get(k) ?? "").trim().slice(0, max);

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(text(fd, "slug", 100));
  return ws && ws.role !== "viewer" ? ws : null;
}

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Answers = { question: string; answer: string }[];

/** What the advisor reads: the strategist's numbers, the business profile and the latest audit's top items. */
async function loadInput(supabase: Supabase, workspaceId: string): Promise<Omit<AdvisorInput, "question" | "answers">> {
  const [brief, { data: profile }, { data: audit }] = await Promise.all([
    loadBriefInput(supabase, workspaceId).catch(() => null),
    supabase.from("business_profiles").select(PROFILE_COLUMNS).eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("site_audits").select("id").eq("workspace_id", workspaceId).eq("status", "done").order("started_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  let auditItems: { title: string; why: string }[] = [];
  if (audit) {
    const { data: items } = await supabase
      .from("plan_items")
      .select("title, why, status, rank")
      .eq("audit_id", audit.id)
      .in("status", ["suggested", "accepted"])
      .order("rank")
      .limit(8);
    auditItems = (items ?? []).map((i) => ({ title: String(i.title), why: String(i.why) }));
  }
  return { profile: toBusinessProfile(profile), brief, auditItems };
}

const recRows = (answer: AdvisorAnswer) =>
  answer.recommendations.map((r) => ({
    title: r.title,
    why: r.why,
    steps: r.steps,
    impact: r.impact,
    effort: r.effort,
    module: r.module,
    playbook_key: r.playbookKey,
    evidence: r.evidence,
    needs_approval: r.needsApproval,
  }));

async function runAndSave(opts: { supabase: Supabase; workspaceId: string; slug: string; feature: "advisor_ask" | "advisor_refine"; question: string; answers: Answers; parent: string | null; open?: boolean }): Promise<FormState> {
  const { supabase, workspaceId, slug, feature, question, answers, parent } = opts;
  const base = await loadInput(supabase, workspaceId);
  // The same target as the server action: the same question and answers.
  const target = sha256Hex(`${question}\n${JSON.stringify(answers)}`).slice(0, 32);
  const result = await runAiTask<{ answer: AdvisorAnswer }>(workspaceId, feature, { target, advisor: { ...base, question, answers } });
  if (!result.ok) return { error: result.error };
  if (!result.runId) return { error: "We couldn't save the answer. Please try again; you weren't charged twice." };
  const { answer } = result.output;
  const { data: id, error } = await supabase.rpc("save_advisor_answer", {
    ws: workspaceId,
    run: result.runId,
    question_in: question,
    stage_in: answer.stage,
    follow_ups_in: answer.followUps,
    recs: recRows(answer),
    parent,
    answers_in: answers.map((a) => a.answer),
  });
  if (error || !id) {
    console.error("[advisor] save failed", error?.code ?? "", error?.message ?? "");
    return { error: "We couldn't save the answer. Please try again; you weren't charged twice." };
  }
  if (opts.open === false) return { ok: String(id) };
  redirect(`/app/${slug}/ask?q=${id}`);
}

/** A new question. */
export async function askAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can ask climbOS." };
  const question = text(fd, "question", MAX_QUESTION_CHARS);
  if (question.length < 10) return { error: "Describe the problem in a sentence or two, for example: bookings are down this month." };
  const supabase = await createClient();
  return runAndSave({ supabase, workspaceId: ws.id, slug: ws.slug, feature: "advisor_ask", question, answers: [], parent: null });
}

/** Answers to climbOS's follow-up questions: a refined answer to the same question. */
export async function refineAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can ask climbOS." };
  const supabase = await createClient();
  const { data: parent } = await supabase
    .from("advisor_questions")
    .select("id, question, follow_ups")
    .eq("workspace_id", ws.id)
    .eq("id", text(fd, "parent", 60))
    .maybeSingle();
  if (!parent) return { error: "That question isn't here any more." };
  const followUps = (Array.isArray(parent.follow_ups) ? parent.follow_ups : []).map(String);
  const answers = followUps.map((q, i) => ({ question: q, answer: text(fd, `answer_${i}`, 500) })).filter((a) => a.answer.length > 0);
  if (!answers.length) return { error: "Answer at least one question." };
  return runAndSave({ supabase, workspaceId: ws.id, slug: ws.slug, feature: "advisor_refine", question: String(parent.question), answers, parent: parent.id });
}

/**
 * Ask climbOS from the assistant: the same run and checks as askAction, answered with the saved question's id
 * (`ok`) instead of opening the page, so the assistant can show the answer in the chat.
 */
export async function askAdvisor(slug: string, question: string): Promise<FormState> {
  const fd = new FormData();
  fd.set("slug", slug);
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can ask climbOS." };
  const q = question.trim().slice(0, MAX_QUESTION_CHARS);
  if (q.length < 10) return { error: "Describe the problem in a sentence or two, for example: bookings are down this month." };
  const supabase = await createClient();
  return runAndSave({ supabase, workspaceId: ws.id, slug: ws.slug, feature: "advisor_ask", question: q, answers: [], parent: null, open: false });
}
