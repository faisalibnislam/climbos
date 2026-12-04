"use server";

// Outreach › Unibox: labels, snooze, reminders, read and archive (one or many),
// drafts, replies, new emails, forwards, files and a deal from a reply. Email
// only goes out when an Owner or Admin clicks Send (drafts climbOS wrote
// included; Members save drafts for them); the engine sends it from the
// mailbox within a minute. The database checks every rule again.

import { refresh } from "next/cache";
import { createClient, currentUser } from "@/lib/supabase/server";
import { userMessage } from "@/lib/db-errors";
import type { SaveResult } from "@/lib/autosave";
import { workspaceBySlug } from "@/lib/workspaces";
import { workspaceCurrency } from "./app/[slug]/leads/currency";
import { parseMoney } from "./crm-input";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Result = { ok: true; message?: string; id?: string } | { ok?: false; error: string };

async function editor(slug: string) {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { ws: null, error: "Workspace not found." };
  if (ws.role === "viewer") return { ws: null, error: "Only people on the team can change conversations." };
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

const ids = (list: unknown, max = 500): string[] | null => {
  if (!Array.isArray(list) || list.length > max) return null;
  const out = list.map(String);
  return out.every((x) => UUID.test(x)) ? [...new Set(out)] : null;
};

/** Queues the reply with its files; requestKey (made once per draft in the browser) makes a double click send one email. */
export async function sendReply(slug: string, thread: string, body: string, requestKey: string, attachments: string[] = []): Promise<Result> {
  const files = ids(attachments, 10);
  if (!UUID.test(thread) || !UUID.test(requestKey) || !files) return { error: "Conversation not found." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const text = body.trim();
  if (!text) return { error: "Write your reply first." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("send_outreach_reply", { thread, body_in: text.slice(0, 10_000), request_key: requestKey, attachment_ids: files });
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

type Patch = { unread?: boolean; archived?: boolean };

/** Read, unread, archive or unarchive many conversations at once (the same checks as one). */
export async function bulkUpdateThreads(slug: string, threads: string[], patch: Patch): Promise<Result> {
  const list = ids(threads);
  if (!list?.length) return { error: "Pick some conversations first." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const clean: Patch = {};
  if (typeof patch.unread === "boolean") clean.unread = patch.unread;
  if (typeof patch.archived === "boolean") clean.archived = patch.archived;
  if (!Object.keys(clean).length) return { error: "Nothing to change." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("bulk_update_outreach_threads", { ids: list, patch: clean });
  if (error) return { error: userMessage(error, "Couldn't change the conversations. Try again.") };
  refresh();
  return { ok: true };
}

export async function bulkLabelThreads(slug: string, threads: string[], label: string | null): Promise<Result> {
  const list = ids(threads);
  if (!list?.length) return { error: "Pick some conversations first." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("bulk_label_outreach_threads", { ids: list, label_in: label });
  if (error) return { error: userMessage(error, "Couldn't change the labels. Try again.") };
  refresh();
  return { ok: true };
}

/** Adds a file to an email being written: a thread's draft (thread) or a new email or forward (null). */
export async function addAttachment(slug: string, thread: string | null, name: string, mime: string, dataB64: string): Promise<Result> {
  if (thread !== null && !UUID.test(thread)) return { error: "Conversation not found." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("add_outreach_attachment", { ws: r.ws.id, thread, name_in: String(name).slice(0, 300), mime_in: String(mime).slice(0, 200), data_b64: String(dataB64) });
  if (error) return { error: userMessage(error, "Couldn't attach the file. Try again.") };
  return { ok: true, id: String(data) };
}

export async function removeAttachment(slug: string, id: string): Promise<Result> {
  if (!UUID.test(id)) return { error: "File not found." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_outreach_attachment", { att: id });
  if (error) return { error: userMessage(error, "Couldn't remove the file. Try again.") };
  return { ok: true };
}

/** One file's bytes (base64), to view or save. */
export async function attachmentFile(slug: string, id: string): Promise<{ ok: true; name: string; mime: string; data: string } | { ok?: false; error: string }> {
  if (!UUID.test(id)) return { error: "File not found." };
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("outreach_attachment_file", { att: id });
  const row = (Array.isArray(data) ? data[0] : data) as { file_name: string; mime: string; data_b64: string } | null;
  if (error || !row) return { error: userMessage(error, "Couldn't open the file. Try again.") };
  return { ok: true, name: row.file_name, mime: row.mime, data: row.data_b64.replace(/\s+/g, "") };
}

export type NewEmail = { thread: string | null; mailbox: string; to: string; subject: string; body: string };

/** Saves a new email as a draft conversation (Members write them; an Owner or Admin sends). Returns its thread id. */
export async function saveNewDraft(slug: string, email: NewEmail): Promise<Result> {
  if ((email.thread !== null && !UUID.test(email.thread)) || !UUID.test(email.mailbox)) return { error: "Pick a mailbox to send from." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_outreach_new_draft", {
    ws: r.ws.id,
    thread: email.thread,
    mailbox: email.mailbox,
    to_in: String(email.to ?? "").slice(0, 320),
    subject_in: String(email.subject ?? "").slice(0, 400),
    body_in: String(email.body ?? "").slice(0, 10_000),
  });
  if (error) return { error: userMessage(error, "Couldn't save") };
  return { ok: true, id: String(data) };
}

export async function discardNewDraft(slug: string, thread: string): Promise<Result> {
  if (!UUID.test(thread)) return { error: "Draft not found." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("discard_outreach_new_draft", { thread });
  if (error) return { error: userMessage(error, "Couldn't delete the draft. Try again.") };
  refresh();
  return { ok: true, message: "Draft deleted" };
}

/** Queues a new email (Owners and Admins). Returns the conversation's id. */
export async function sendNewEmail(slug: string, email: NewEmail & { requestKey: string; attachments: string[] }): Promise<Result> {
  const files = ids(email.attachments, 10);
  if (!UUID.test(email.mailbox)) return { error: "Pick a mailbox to send from." };
  if (!UUID.test(email.requestKey) || !files || (email.thread !== null && !UUID.test(email.thread))) return { error: "Couldn't send the email. Try again." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("send_outreach_email", {
    ws: r.ws.id,
    mailbox: email.mailbox,
    to_in: String(email.to ?? "").slice(0, 320),
    subject_in: String(email.subject ?? "").slice(0, 400),
    body_in: String(email.body ?? "").slice(0, 10_000),
    request_key: email.requestKey,
    attachment_ids: files,
    thread: email.thread,
  });
  if (error) return { error: userMessage(error, "Couldn't send the email. Try again.") };
  refresh();
  return { ok: true, id: String((data as { thread?: string } | null)?.thread ?? ""), message: "Email sent" };
}

/** Forwards one message (Owners and Admins), with its files unless keepFiles is false. Returns the new conversation's id. */
export async function forwardMessage(
  slug: string,
  message: string,
  fwd: { to: string; note: string; requestKey: string; keepFiles: boolean; attachments: string[] },
): Promise<Result> {
  const files = ids(fwd.attachments, 10);
  if (!UUID.test(message) || !UUID.test(fwd.requestKey) || !files) return { error: "Message not found." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("forward_outreach_message", {
    message,
    to_in: String(fwd.to ?? "").slice(0, 320),
    note_in: String(fwd.note ?? "").slice(0, 5_000),
    request_key: fwd.requestKey,
    keep_files: fwd.keepFiles !== false,
    attachment_ids: files,
  });
  if (error) return { error: userMessage(error, "Couldn't forward the email. Try again.") };
  refresh();
  return { ok: true, id: String((data as { thread?: string } | null)?.thread ?? ""), message: "Forwarded" };
}

/** A deal from a conversation, with its person and their company filled in. Returns the deal's id. */
export async function createDealFromThread(slug: string, thread: string, title: string, value: string): Promise<Result> {
  if (!UUID.test(thread)) return { error: "Conversation not found." };
  const r = await editor(slug);
  if (!r.ws) return { error: r.error };
  const name = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!name) return { error: "Give the deal a name." };
  const cents = parseMoney(String(value ?? ""));
  if (cents === null) return { error: "Enter the value as a number, for example 1200." };
  const supabase = await createClient();
  const { data: t, error: readError } = await supabase.from("outreach_threads").select("contact_id, contact:contacts(company_id)").eq("workspace_id", r.ws.id).eq("id", thread).maybeSingle();
  if (readError || !t) return { error: "Conversation not found." };
  const row = t as unknown as { contact_id: string | null; contact: { company_id: string | null } | null };
  const currency = await workspaceCurrency(supabase, r.ws.id);
  const user = await currentUser();
  const { data, error } = await supabase
    .from("deals")
    .insert({ workspace_id: r.ws.id, title: name, value_cents: cents, currency, contact_id: row.contact_id, company_id: row.contact?.company_id ?? null, source: "outreach", created_by: user?.id ?? null, assignee: user?.id ?? null })
    .select("id")
    .single();
  if (error || !data) return { error: userMessage(error, "We couldn't add the deal.") };
  refresh();
  return { ok: true, id: String(data.id), message: "Deal added" };
}
