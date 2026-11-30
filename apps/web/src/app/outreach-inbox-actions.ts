"use server";

// Outreach › Unibox: labels, snooze, reminders, read and archive, drafts and
// replies. A reply only goes out when a person clicks Send (drafts climbOS
// wrote included); the worker sends it from the same mailbox, in the thread.

import { refresh } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { userMessage } from "@/lib/db-errors";
import type { SaveResult } from "@/lib/autosave";
import { workspaceBySlug } from "@/lib/workspaces";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Result = { ok: true; message?: string; id?: string } | { ok?: false; error: string };

async function editor(slug: string) {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { ws: null, error: "Workspace not found." };
  if (ws.role === "viewer") return { ws: null, error: "Viewers can't change conversations. Ask an owner or editor." };
  return { ws, error: null };
}

export async function setThreadLabel(slug: string, thread: string, label: string | null): Promise<Result> {
  if (!UUID.test(thread)) return { error: "Conversation not found." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_outreach_thread_label", { thread, label_in: label });
  if (error) return { error: userMessage(error, "Couldn't change the label. Try again.") };
  refresh();
  return { ok: true };
}

type ThreadPatch = { unread?: boolean; archived?: boolean; snoozed_until?: string | null; remind_at?: string | null };

export async function updateThread(slug: string, thread: string, patch: ThreadPatch, opts: { quiet?: boolean } = {}): Promise<Result> {
  if (!UUID.test(thread)) return { error: "Conversation not found." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const clean: ThreadPatch = {};
  if (typeof patch.unread === "boolean") clean.unread = patch.unread;
  if (typeof patch.archived === "boolean") clean.archived = patch.archived;
  for (const k of ["snoozed_until", "remind_at"] as const) if (k in patch) clean[k] = patch[k] ? new Date(String(patch[k])).toISOString() : null;
  const supabase = await createClient();
  const { error } = await supabase.rpc("update_outreach_thread", { thread, patch: clean });
  if (error) return { error: userMessage(error, "Couldn't change the conversation. Try again.") };
  if (!opts.quiet) refresh();
  return { ok: true };
}

export async function saveDraft(slug: string, thread: string, body: string): Promise<SaveResult> {
  if (!UUID.test(thread)) return { error: "Conversation not found." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_outreach_draft", { thread, body_in: body.slice(0, 10_000) });
  if (error) return { error: userMessage(error, "Couldn't save") };
  return { ok: true };
}

/** Queues the reply; requestKey (made once per draft in the browser) makes a double click send one email. */
export async function sendReply(slug: string, thread: string, body: string, requestKey: string): Promise<Result> {
  if (!UUID.test(thread) || !UUID.test(requestKey)) return { error: "Conversation not found." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const text = body.trim();
  if (!text) return { error: "Write your reply first." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("send_outreach_reply", { thread, body_in: text.slice(0, 10_000), request_key: requestKey });
  if (error) return { error: userMessage(error, "Couldn't send the reply. Try again.") };
  refresh();
  return { ok: true, id: String(data ?? ""), message: "Reply sent" };
}

export async function saveLabel(slug: string, name: string, tone: string): Promise<Result> {
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_outreach_label", { ws: r.ws.id, name_in: name, tone_in: tone });
  if (error) return { error: userMessage(error, "Couldn't add the label. Try again.") };
  refresh();
  return { ok: true, message: "Label added" };
}

export async function deleteLabel(slug: string, key: string): Promise<Result> {
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_outreach_label", { ws: r.ws.id, key_in: key });
  if (error) return { error: userMessage(error, "Couldn't remove the label. Try again.") };
  refresh();
  return { ok: true, message: "Label removed" };
}
