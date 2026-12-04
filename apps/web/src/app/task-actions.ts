"use server";

// Tasks, reminders and logged calls and meetings (docs/audit-basics-2026-12.md items 6 and 15). Each action is one
// database call made as the signed-in person; the functions in migration 20261226500300_tasks_and_logged_calls
// do the real checks (who may change what, links in the same workspace, outcomes, times). These tidy the input
// and refresh the open page.

import { refresh } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { userMessage } from "@/lib/db-errors";
import { trashOne } from "@/lib/trash";
import type { InteractionKind, TaskLinks } from "@/lib/tasks";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : null);
const iso = (v: unknown) => (typeof v === "string" && v && !Number.isNaN(new Date(v).getTime()) ? new Date(v).toISOString() : null);

export type TaskResult = { ok: true; id?: string } | { error: string };

async function team(slug: string) {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." as const };
  if (ws.role === "viewer") return { error: "Only people on the team can change tasks." as const };
  return { ws };
}

export type TaskInput = {
  title: string;
  /** ISO time, or null for no due date. */
  dueAt?: string | null;
  notes?: string | null;
  /** Someone on the team; empty means me. */
  assignee?: string | null;
  links?: TaskLinks;
  /** Where it was made, e.g. "unibox" with { thread_id } (the Unibox hook). */
  source?: "manual" | "unibox";
  details?: Record<string, string>;
};

export async function createTask(slug: string, input: TaskInput): Promise<TaskResult> {
  const r = await team(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  const title = (input.title ?? "").trim();
  if (title.length < 2) return { error: "Say what the task is." };
  if (title.length > 200) return { error: "Keep the title under 200 characters." };
  if ((input.notes ?? "").length > 4000) return { error: "Notes are at most 4,000 characters." };
  const l = input.links ?? {};
  const details = Object.fromEntries(Object.entries(input.details ?? {}).filter(([k, v]) => /^[a-z_]{1,40}$/.test(k) && typeof v === "string").map(([k, v]) => [k, v.slice(0, 200)]));
  const { data, error } = await (await createClient()).rpc("create_task", {
    ws: r.ws.id,
    title_in: title,
    due_in: iso(input.dueAt),
    notes_in: input.notes?.trim() || null,
    assignee_in: id(input.assignee),
    contact_in: id(l.contactId),
    company_in: id(l.companyId),
    deal_in: id(l.dealId),
    opportunity_in: id(l.opportunityId),
    source_in: input.source === "unibox" ? "unibox" : "manual",
    details_in: details,
  });
  if (error) return { error: userMessage(error, "The task wasn't saved. Try again.") };
  refresh();
  return { ok: true, id: data as string };
}

export type TaskPatch = { title?: string; notes?: string | null; dueAt?: string | null; assignee?: string | null };

/** Saves the fields given (the task sheet's autosave and Snooze). A new due time reminds again. */
export async function updateTask(slug: string, taskId: string, patch: TaskPatch): Promise<TaskResult> {
  const r = await team(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  if (!id(taskId)) return { error: "Task not found." };
  const p: Record<string, unknown> = {};
  if (patch.title !== undefined) p.title = patch.title.trim();
  if (patch.notes !== undefined) p.notes = patch.notes ?? "";
  if (patch.dueAt !== undefined) p.due_at = iso(patch.dueAt);
  if (patch.assignee !== undefined) p.assignee = id(patch.assignee);
  if (!Object.keys(p).length) return { ok: true };
  const { error } = await (await createClient()).rpc("update_task", { task: taskId, patch: p });
  if (error) return { error: userMessage(error, "Couldn't save the task. Try again.") };
  refresh();
  return { ok: true };
}

export async function setTaskDone(slug: string, taskId: string, done: boolean): Promise<TaskResult> {
  const r = await team(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  if (!id(taskId)) return { error: "Task not found." };
  const { error } = await (await createClient()).rpc("set_task_done", { task: taskId, done });
  if (error) return { error: userMessage(error, "Couldn't update the task. Try again.") };
  refresh();
  return { ok: true };
}

/** Moves the task to the Trash (whoever made it, whoever it's for, or an Owner or Admin); `undo` restores it. */
export async function deleteTask(slug: string, taskId: string): Promise<TaskResult & { undo?: string }> {
  const r = await team(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  if (!id(taskId)) return { error: "Task not found." };
  const undo = await trashOne(await createClient(), r.ws.id, "task", taskId);
  if (!undo) return { error: "Only whoever made it, whoever it's for, or an Owner or Admin can delete a task." };
  refresh();
  return { ok: true, undo };
}

// ---------------------------------------------------------------------------
// Logged calls and meetings.

export type InteractionInput = {
  kind: InteractionKind;
  /** ISO time it happened. */
  at: string;
  durationMin?: number | null;
  outcome?: string | null;
  notes?: string | null;
  attendees?: string[];
  companyId?: string | null;
  dealId?: string | null;
  followUp?: { title: string; dueAt?: string | null; assignee?: string | null } | null;
};

export async function logInteraction(slug: string, input: InteractionInput): Promise<TaskResult & { taskId?: string | null }> {
  const r = await team(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  if (input.kind !== "call" && input.kind !== "meeting") return { error: "Log a call or a meeting." };
  const at = iso(input.at);
  if (!at) return { error: "Say when it happened." };
  if ((input.notes ?? "").length > 4000) return { error: "Notes are at most 4,000 characters." };
  const attendees = (input.attendees ?? []).map(id).filter((x): x is string => !!x);
  const f = input.followUp && input.followUp.title.trim() ? { title: input.followUp.title.trim().slice(0, 200), due_at: iso(input.followUp.dueAt) ?? "", assignee: id(input.followUp.assignee) ?? "" } : null;
  const { data, error } = await (await createClient()).rpc("log_interaction", {
    ws: r.ws.id,
    kind_in: input.kind,
    at_in: at,
    duration_in: typeof input.durationMin === "number" && Number.isFinite(input.durationMin) ? Math.round(input.durationMin) : null,
    outcome_in: input.outcome || null,
    notes_in: input.notes?.trim() || null,
    attendees_in: attendees,
    company_in: id(input.companyId),
    deal_in: id(input.dealId),
    follow_up: f,
  });
  if (error) return { error: userMessage(error, `The ${input.kind} wasn't logged. Try again.`) };
  refresh();
  const out = (data ?? {}) as { id?: number; task_id?: string | null };
  return { ok: true, id: out.id !== undefined ? String(out.id) : undefined, taskId: out.task_id ?? null };
}

export type InteractionPatch = { at?: string; durationMin?: number | null; outcome?: string | null; notes?: string | null; attendees?: string[] };

/** Changes a logged call or meeting. Only whoever logged it, or an Owner or Admin. */
export async function updateInteraction(slug: string, activityId: number, patch: InteractionPatch): Promise<TaskResult> {
  const r = await team(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  if (!Number.isSafeInteger(activityId) || activityId <= 0) return { error: "Not found." };
  const p: Record<string, unknown> = {};
  if (patch.at !== undefined) {
    const at = iso(patch.at);
    if (!at) return { error: "Say when it happened." };
    p.at = at;
  }
  if (patch.durationMin !== undefined) p.duration_min = typeof patch.durationMin === "number" && Number.isFinite(patch.durationMin) ? Math.round(patch.durationMin) : null;
  if (patch.outcome !== undefined) p.outcome = patch.outcome || null;
  if (patch.notes !== undefined) p.notes = patch.notes ?? "";
  if (patch.attendees !== undefined) p.attendees = patch.attendees.map(id).filter(Boolean);
  if (!Object.keys(p).length) return { ok: true };
  const { error } = await (await createClient()).rpc("update_interaction", { activity: activityId, patch: p });
  if (error) return { error: userMessage(error, "Couldn't save it. Try again.") };
  refresh();
  return { ok: true };
}

/** Moves a logged call or meeting to the Trash (Last contacted is worked out again); `undo` restores it. */
export async function deleteInteraction(slug: string, activityId: number): Promise<TaskResult & { undo?: string }> {
  const r = await team(slug);
  if ("error" in r) return { error: r.error ?? "Workspace not found." };
  if (!Number.isSafeInteger(activityId) || activityId <= 0) return { error: "Not found." };
  const undo = await trashOne(await createClient(), r.ws.id, "interaction", activityId);
  if (!undo) return { error: "Only whoever logged it or an Owner or Admin can delete it." };
  refresh();
  return { ok: true, undo };
}
