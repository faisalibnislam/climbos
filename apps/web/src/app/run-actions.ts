"use server";

// "Make it happen" (packages/runs, migration 20261130180000_make_it_happen.sql).
// The web app plans a run (recipe defaults, the AI planner through runAi,
// what to ask the owner, the estimate), saves the owner's changes, takes a
// CSV upload through the import flow, and starts, answers, cancels, undoes
// and repeats runs. The worker does the work (apps/worker/src/tasks/playbook-run.ts).
// Every write goes through a database function that checks the member can
// edit the workspace; the worker validates the params again before running.

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { guessMapping, mapPeople, parseCsv } from "@climbos/leads";
import { describeRun, missingInputs, planRun, readInputValues, relationshipOf, replanRun, storedEstimate, type FileInputValue, type InputSpec } from "@climbos/runs";
import { aiStatus } from "@/lib/ai";
import { userMessage } from "@/lib/db-errors";
import { IMPORT_ATTESTATION } from "@/lib/lead-import";
import { domainOf } from "@/lib/leads-input";
import { readDateColumn } from "@/lib/run-file-dates";
import { aiFiller, loadPlanFacts, planContext, planItemRecommendation, recipeForRec, REC_COLUMNS, type AnyRecipe, type RecRow } from "@/lib/runs";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

export type RunFormState = { error?: string; ok?: string; requestId?: string; missing?: string[] } | undefined;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (fd: FormData, k: string, max = 200) => String(fd.get(k) ?? "").trim().slice(0, max);

async function editor(fd: FormData) {
  const ws = await workspaceBySlug(str(fd, "slug", 100));
  return ws && ws.role !== "viewer" ? ws : null;
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

type RunRow = {
  id: string;
  workspace_id: string;
  recommendation_id: string | null;
  playbook_key: string;
  title: string;
  status: string;
  checklist: boolean;
  params: Record<string, unknown>;
  guessed: string[];
  state: { waiting?: InputSpec | null } | null;
};


async function loadRun(supabase: Supabase, workspaceId: string, id: string) {
  if (!UUID.test(id)) return null;
  const { data: run } = await supabase
    .from("playbook_runs")
    .select("id, workspace_id, recommendation_id, playbook_key, title, status, checklist, params, guessed, state")
    .eq("workspace_id", workspaceId)
    .eq("id", id)
    .maybeSingle();
  if (!run) return null;
  const { data: rec } = run.recommendation_id ? await supabase.from("advisor_recommendations").select(REC_COLUMNS).eq("id", run.recommendation_id).maybeSingle() : { data: null };
  const r = run as unknown as RunRow;
  const recipe: AnyRecipe = recipeForRec({ playbook_key: r.playbook_key === "custom" ? null : r.playbook_key, title: r.title, steps: (rec?.steps as string[] | undefined) ?? [], module: (rec?.module as string | undefined) ?? "plan" }).recipe;
  return { run: r, rec: (rec as RecRow | null) ?? null, recipe };
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

/** "Make it happen" on a recommendation: plans a run (or reopens the open one) and opens the run screen. */
export async function makeItHappen(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editor(fd);
  if (!ws) return { error: "Only people on the team can do this." };
  const supabase = await createClient();
  // A growth plan item (item) gets its own recommendation row first; Ask climbOS sends the recommendation (rec).
  const itemId = str(fd, "item", 60);
  let rec: RecRow | null = null;
  if (UUID.test(itemId)) {
    const found = await planItemRecommendation(supabase, ws.id, itemId);
    if ("error" in found) return { error: found.error };
    rec = found.rec;
  } else {
    const recId = str(fd, "rec", 60);
    const { data } = UUID.test(recId) ? await supabase.from("advisor_recommendations").select(REC_COLUMNS).eq("workspace_id", ws.id).eq("id", recId).maybeSingle() : { data: null };
    rec = (data as unknown as RecRow | null) ?? null;
  }
  if (!rec) return { error: "That recommendation isn't here any more." };
  const { data: open } = await supabase.from("playbook_runs").select("id").eq("recommendation_id", rec.id).in("status", ["draft", "queued", "running", "needs_input"]).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (open) redirect(`/app/${ws.slug}/runs/${open.id}`);

  const r = rec;
  const { key, recipe } = recipeForRec(r);
  const facts = await loadPlanFacts(supabase, ws, r);
  const ctx = planContext(supabase, facts);
  let planned;
  try {
    const ai = recipe.planner ? await aiStatus(supabase, ws.id) : null;
    const canUseAi = ai && ai.access.kind !== "off" && (ai.access.kind === "own" || ai.balance >= 1);
    planned = await planRun(recipe, ctx, canUseAi ? aiFiller(supabase, ws.id, key) : undefined);
  } catch (e) {
    console.error("[runs] planning failed", e instanceof Error ? e.message : e);
    return { error: "climbOS couldn't plan this right now. Please try again." };
  }
  const { data: id, error } = await supabase.rpc("create_playbook_run", {
    ws: ws.id,
    rec: r.id,
    key_in: key,
    // A growth plan item keeps its own name (several items share the fix-brief playbook).
    title_in: r.plan_item_id || recipe.title.length < 3 ? r.title : recipe.title,
    params_in: planned.params,
    guessed_in: planned.guessed,
    estimate_in: storedEstimate(planned.estimate),
    checklist_in: !!recipe.checklist,
  });
  if (error || !id) return { error: userMessage(error, "We couldn't plan this. Please try again.") };
  redirect(`/app/${ws.slug}/runs/${String(id)}`);
}

/** The owner changed the plan's inputs: merge, clamp, re-read the workspace, estimate again. */
export async function saveRunInputs(_: RunFormState, fd: FormData): Promise<RunFormState> {
  const ws = await editor(fd);
  if (!ws) return { error: "Only owners and editors can change this." };
  const supabase = await createClient();
  const loaded = await loadRun(supabase, ws.id, str(fd, "run", 60));
  if (!loaded) return { error: "Run not found." };
  const { run, rec, recipe } = loaded;
  if (run.status !== "draft") return { error: "This run has started; its plan can't change." };
  const facts = await loadPlanFacts(supabase, ws, rec);
  const specs = recipe.inputs(run.params, facts, run.guessed);
  const patch = readInputValues(specs, fd);
  let next;
  try {
    next = await replanRun(recipe, run.params, patch, run.guessed, planContext(supabase, facts));
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Those settings don't work." };
  }
  const { error } = await supabase.rpc("update_playbook_run", { run: run.id, params_in: next.params, guessed_in: next.guessed, estimate_in: storedEstimate(next.estimate) });
  if (error) return { error: userMessage(error, "We couldn't save the plan.") };
  refresh();
  return { ok: "Plan updated.", missing: next.missing };
}

// ---------------------------------------------------------------------------
// Upload (import-existing-contacts)
// ---------------------------------------------------------------------------

const MAX_CSV_CHARS = 950_000;
const RELATIONSHIP_COLUMN = /\b(status|type|relationship|segment|stage|tag|tags|category|customer|lifecycle)\b/i;

/** A contacts CSV for a run: held as an import batch until the run imports it, like the Leads import. */
export async function uploadRunFile(_: RunFormState, fd: FormData): Promise<RunFormState> {
  const ws = await editor(fd);
  if (!ws) return { error: "Only owners and editors can import contacts." };
  const supabase = await createClient();
  const loaded = await loadRun(supabase, ws.id, str(fd, "run", 60));
  if (!loaded || loaded.run.status !== "draft") return { error: "This run can't take a file now." };
  const { run, recipe, rec } = loaded;
  const text = String(fd.get("csv") ?? "");
  if (!text.trim()) return { error: "Choose a CSV file first." };
  if (text.length > MAX_CSV_CHARS) return { error: "That file is too big. Split it into files under 900 KB." };
  if (!["on", "true", "1"].includes(String(fd.get("attested") ?? ""))) return { error: "Confirm you have permission to contact these people." };
  const rows = parseCsv(text, 5001);
  if (rows.length < 2) return { error: "The file needs a header row and at least one row." };
  const header = rows[0]!;
  const mapping = guessMapping(header, "people");
  if (!Object.values(mapping).includes("email")) return { error: "climbOS couldn't find an email column. Name it “Email” and upload again." };
  const mapped = mapPeople(rows, mapping);
  if (!mapped.rows.length) return { error: "No rows with an email address in this file." };
  const facts = await loadPlanFacts(supabase, ws, rec);
  // Journeys recipes: a list of the business's own customers (imported as customers unless the file states consent), and maybe a date column.
  const fileSpec = describeRun(recipe, run.params, run.guessed, { facts }).inputs.find((i) => i.kind === "file");
  const asCustomers = !!fileSpec?.customers && !Object.values(mapping).includes("consent");
  const payload = mapped.rows.map((p) => ({
    full_name: p.full_name,
    email: p.email,
    phone: p.phone,
    role: p.role,
    linkedin_url: p.linkedin && /^https:\/\/www\.linkedin\.com\/in\//.test(p.linkedin) ? p.linkedin : null,
    company: p.company,
    company_domain: domainOf(p.company_website ?? (p.email ? p.email.split("@")[1]! : null)),
    consent: asCustomers ? "customer" : p.consent,
    consent_source: asCustomers ? "Customer list uploaded by the owner for Make it happen" : p.consent_source,
  }));
  // Past customer, warm or cold, from a column like "Status" when the file has one.
  const col = header.findIndex((h, i) => RELATIONSHIP_COLUMN.test(h) && !(i in mapping));
  const emailCol = Number(Object.entries(mapping).find(([, f]) => f === "email")?.[0] ?? -1);
  const tags: Record<string, "p" | "w" | "c"> = {};
  if (col >= 0 && emailCol >= 0) {
    for (const row of rows.slice(1)) {
      const email = (row[emailCol] ?? "").trim().toLowerCase();
      const rel = relationshipOf(row[col]);
      if (email.includes("@") && rel) tags[email] = rel === "past_customer" ? "p" : rel === "warm" ? "w" : "c";
    }
  }
  const filename = str(fd, "filename", 200) || "contacts.csv";
  const { data: batch, error } = await supabase
    .from("lead_import_batches")
    .insert({ workspace_id: ws.id, kind: "people", contact_kind: "business", attested: true, attestation_text: IMPORT_ATTESTATION, filename, mapping, data: payload, pre_skipped: mapped.skipped.slice(0, 200), rows_total: rows.length - 1 })
    .select("id")
    .single();
  if (error || !batch) return { error: userMessage(error, "We couldn't take the file.") };
  // A file chosen earlier for this run isn't needed any more.
  const previous = (run.params.file as FileInputValue | null | undefined)?.batchId;
  if (previous && UUID.test(previous)) await supabase.from("lead_import_batches").delete().eq("id", previous).eq("workspace_id", ws.id);
  const file: FileInputValue = { batchId: String(batch.id), filename, rows: payload.length, columns: header.slice(0, 60) };
  const column = col >= 0 && Object.keys(tags).length ? header[col]!.slice(0, 80) : "";
  const dated = fileSpec?.dates ? readDateColumn(rows, new Set(Object.keys(mapping).map(Number)), emailCol) : null;
  const next = await replanRun(recipe, run.params, { file, column, tags, ...(column ? { mode: "column" } : {}), ...(fileSpec?.dates ? { dates: dated?.dates ?? {}, dateColumn: dated?.column ?? "" } : {}) }, run.guessed, planContext(supabase, facts));
  const { error: saveError } = await supabase.rpc("update_playbook_run", { run: run.id, params_in: next.params, guessed_in: next.guessed, estimate_in: storedEstimate(next.estimate) });
  if (saveError) return { error: userMessage(saveError, "We couldn't save the file to this run.") };
  refresh();
  const skipped = mapped.skipped.length;
  return { ok: `${payload.length} ${payload.length === 1 ? "person" : "people"} ready to import${skipped ? `, ${skipped} rows skipped` : ""}${column ? `. Using the “${column}” column for who's who.` : "."}${dated ? ` Dates from “${dated.column}”: ${Object.keys(dated.dates).length} ${Object.keys(dated.dates).length === 1 ? "row" : "rows"}.` : fileSpec?.dates ? " No date column found." : ""}` };
}

// ---------------------------------------------------------------------------
// Start, answer, cancel, try again
// ---------------------------------------------------------------------------

export async function startRun(_: RunFormState, fd: FormData): Promise<RunFormState> {
  const ws = await editor(fd);
  if (!ws) return { error: "Only owners and editors can start this." };
  const supabase = await createClient();
  const loaded = await loadRun(supabase, ws.id, str(fd, "run", 60));
  if (!loaded) return { error: "Run not found." };
  const { run, rec, recipe } = loaded;
  if (run.status !== "draft" && run.status !== "failed") return { error: "This run has already started." };
  if (run.status === "draft") {
    const facts = await loadPlanFacts(supabase, ws, rec);
    let described;
    try {
      described = describeRun(recipe, run.params, run.guessed, { facts });
    } catch (e) {
      return { error: e instanceof Error ? e.message : "These settings don't work." };
    }
    const missing = missingInputs(described.inputs, described.params as Record<string, unknown>, facts);
    if (missing.length) return { error: `Before starting: ${missing.map((m) => m.label.toLowerCase()).join("; ")}.`, missing: missing.map((m) => m.key) };
    // Store the estimate the owner just saw (connections or the AI key may have changed since planning).
    await supabase.rpc("update_playbook_run", { run: run.id, params_in: described.params, guessed_in: described.guessed, estimate_in: storedEstimate(described.estimate) });
  }
  const { data, error } = await supabase.rpc("start_playbook_run", { run: run.id });
  if (error) return { error: userMessage(error, "We couldn't start this. Please try again.") };
  refresh();
  return data ? { requestId: String(data), ok: "Started." } : { ok: "Started." };
}

/** The owner's answer to the question a run paused on. */
export async function answerRun(_: RunFormState, fd: FormData): Promise<RunFormState> {
  const ws = await editor(fd);
  if (!ws) return { error: "Only owners and editors can answer this." };
  const supabase = await createClient();
  const loaded = await loadRun(supabase, ws.id, str(fd, "run", 60));
  const spec = loaded?.run.state?.waiting;
  if (!loaded || loaded.run.status !== "needs_input" || !spec) return { error: "This run isn't waiting for an answer." };
  const value = readInputValues([spec], fd)[spec.key];
  if (spec.required && (value === undefined || (Array.isArray(value) && !value.length) || value === "")) return { error: "Pick at least one to carry on." };
  const capped = Array.isArray(value) && spec.max ? value.slice(0, spec.max) : value;
  const { data, error } = await supabase.rpc("answer_playbook_run", { run: loaded.run.id, key_in: spec.key, value_in: capped ?? null });
  if (error) return { error: userMessage(error, "We couldn't save your answer.") };
  refresh();
  return { requestId: String(data), ok: "Carrying on." };
}

export async function cancelRun(fd: FormData): Promise<void> {
  const ws = await editor(fd);
  if (!ws) return;
  const supabase = await createClient();
  const { error } = await supabase.rpc("cancel_playbook_run", { run: str(fd, "run", 60) });
  if (error) console.error("[runs] cancel failed", error.message);
  refresh();
}

export async function undoRun(_: RunFormState, fd: FormData): Promise<RunFormState> {
  const ws = await editor(fd);
  if (!ws) return { error: "Only owners and editors can undo a run." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("undo_playbook_run", { run: str(fd, "run", 60) });
  if (error) return { error: userMessage(error, "We couldn't undo this run.") };
  refresh();
  const r = (data ?? {}) as { undone?: number; kept?: number };
  return { ok: `Undone: ${r.undone ?? 0} removed${r.kept ? `, ${r.kept} couldn't be undone (listed below)` : ""}.` };
}

// ---------------------------------------------------------------------------
// Repeats and checklists
// ---------------------------------------------------------------------------

export async function repeatWeekly(_: RunFormState, fd: FormData): Promise<RunFormState> {
  const ws = await editor(fd);
  if (!ws) return { error: "Only owners and editors can set this up." };
  const supabase = await createClient();
  const loaded = await loadRun(supabase, ws.id, str(fd, "run", 60));
  if (!loaded) return { error: "Run not found." };
  const { run, recipe } = loaded;
  if (!recipe.repeatable || !recipe.weekly) return { error: "This one doesn't repeat." };
  const { error } = await supabase.rpc("schedule_playbook_run", { run: run.id, params_in: recipe.weekly(recipe.params.parse(run.params)), every_days_in: 7 });
  if (error) return { error: userMessage(error, "We couldn't set up the repeat.") };
  refresh();
  return { ok: recipe.weeklyNote ? `Repeats every week. ${recipe.weeklyNote}` : "Repeats every week." };
}

export async function setSchedule(fd: FormData): Promise<void> {
  const ws = await editor(fd);
  if (!ws) return;
  const status = str(fd, "status", 20);
  if (!["active", "paused", "stopped"].includes(status)) return;
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_playbook_schedule", { schedule: str(fd, "schedule", 60), status_in: status });
  if (error) console.error("[runs] schedule failed", error.message);
  refresh();
}

export async function tickStep(fd: FormData): Promise<void> {
  const ws = await editor(fd);
  if (!ws) return;
  const supabase = await createClient();
  const { error } = await supabase.rpc("tick_playbook_step", { run: str(fd, "run", 60), step: Number(str(fd, "step", 3)), checked: str(fd, "checked", 5) === "true" });
  if (error) console.error("[runs] tick failed", error.message);
  refresh();
}
