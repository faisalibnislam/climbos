"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { adviseOwner, MAX_QUESTION_CHARS, type AdvisorAnswer, type AdvisorInput } from "@climbos/plan/advisor";
import { runAi } from "@/lib/ai";
import { providerFailed } from "@/lib/ai-features";
import { loadBriefInput, toBusinessProfile } from "@/lib/strategist";
import { sha256Hex } from "@/lib/sha256";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

// Ask climbOS (packages/plan/src/advisor). Every run goes through runAi (credits,
// daily cap, own key, refunds). The checked answer is saved with
// save_advisor_answer (migration 20261129370000), which only accepts a finished
// advisor run of this workspace by this member, once.

// profile: the v2 business profile, read first by toBusinessProfile (lib/strategist.ts).
const PROFILE_COLUMNS = "website_url, business_model, offerings, customers, locations, channels, goal, profile";
const text = (fd: FormData, k: string, max: number) => String(fd.get(k) ?? "").trim().slice(0, max);

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(text(fd, "slug", 100));
  return ws && ws.role !== "viewer" ? ws : null;
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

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

/** The AI run's target: the same question and answers give the same target. */
const adviceTarget = (question: string, answers: { question: string; answer: string }[]) => sha256Hex(`${question}\n${JSON.stringify(answers)}`).slice(0, 32);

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

async function runAndSave(opts: {
  supabase: Supabase;
  workspaceId: string;
  slug: string;
  feature: "advisor_ask" | "advisor_refine";
  question: string;
  answers: { question: string; answer: string }[];
  parent: string | null;
  /** false: answer with the saved question's id instead of opening it (the assistant's ask_advisor tool). */
  open?: boolean;
}): Promise<FormState> {
  const { supabase, workspaceId, slug, feature, question, answers, parent } = opts;
  const base = await loadInput(supabase, workspaceId);
  const result = await runAi<{ answer: AdvisorAnswer }>({
    supabase,
    workspaceId,
    feature,
    tier: "analysis",
    target: adviceTarget(question, answers),
    call: async (model) => {
      const answer = await adviseOwner({ ...base, question, answers }, model);
      if (!answer.usedAi) {
        const reason = answer.rejected.map((r) => `${r.target}: ${r.reasons.join("; ")}`).join(" | ") || "no recommendation passed the checks";
        return { ok: false, reason, usage: answer.usage, failure: providerFailed(reason) ? "provider_error" : "rejected" };
      }
      return { ok: true, usage: answer.usage, output: { answer } };
    },
  });
  if (!result.ok) return { error: result.error };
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
  const answers = followUps
    .map((q, i) => ({ question: q, answer: text(fd, `answer_${i}`, 500) }))
    .filter((a) => a.answer.length > 0);
  if (!answers.length) return { error: "Answer at least one question." };
  return runAndSave({ supabase, workspaceId: ws.id, slug: ws.slug, feature: "advisor_refine", question: String(parent.question), answers, parent: parent.id });
}

/** "Add to my plan", "Done", "Not for us", or back to new. */
/** Done, Not for us, Add to my plan and Undo on a recommendation. Shown at once on the page (useOptimistic), rolled back on an error. */
export async function setAdviceStatus(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can change recommendations." };
  const status = text(fd, "status", 20);
  if (!["new", "planned", "done", "dismissed"].includes(status)) return { error: "That isn't a recommendation status." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_advisor_status", { rec: text(fd, "rec", 60), new_status: status });
  if (error) {
    console.error("[advisor] status failed", error.code ?? "", error.message);
    return { error: "We couldn't change this recommendation. Try again." };
  }
  refresh();
  return { ok: "Saved." };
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
