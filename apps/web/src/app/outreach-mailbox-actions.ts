"use server";

// Outreach › Mailboxes: a mailbox's settings (autosaved), pause and resume,
// warm-up opt-in (owners only, with the exact wording they agreed to), removal
// and placement tests. Connecting happens in one click through
// /api/connections/mailbox/<provider>/start; nothing here is technical.

import { refresh } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { userMessage } from "@/lib/db-errors";
import type { SaveResult } from "@/lib/autosave";
import { workspaceBySlug } from "@/lib/workspaces";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Result = { ok: true; message?: string } | { ok?: false; error: string };

async function member(slug: string, need: "editor" | "owner") {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { ws: null, error: "Workspace not found." };
  if (need === "owner" && ws.role !== "owner") return { ws: null, error: "Only the workspace owner can do this." };
  if (need === "editor" && ws.role === "viewer") return { ws: null, error: "Viewers can't change mailboxes. Ask an owner or editor." };
  return { ws, error: null };
}

const PATCH_KEYS = new Set(["sender_name", "signature", "daily_limit", "min_gap_minutes", "random_gap_minutes", "send_days", "send_start_minute", "send_end_minute", "time_zone", "tags", "status"]);

/** Saves some of a mailbox's settings. Used by the autosaving fields and the pause switch. */
export async function updateMailbox(slug: string, mailbox: string, patch: Record<string, unknown>): Promise<SaveResult> {
  if (!UUID.test(mailbox)) return { error: "Mailbox not found." };
  const r = await member(slug, "editor");
  if (!r.ws) return { error: r.error };
  const clean = Object.fromEntries(Object.entries(patch ?? {}).filter(([k]) => PATCH_KEYS.has(k)));
  if (!Object.keys(clean).length) return { ok: true };
  const supabase = await createClient();
  const { error } = await supabase.rpc("update_outreach_mailbox", { mailbox, patch: clean });
  if (error) return { error: userMessage(error, "Couldn't save") };
  refresh();
  return { ok: true };
}

/** Switches warm-up on (with the wording the owner agreed to) or off. */
export async function setWarmup(slug: string, mailbox: string, enabled: boolean, opts: { consent?: string; slow?: boolean; target?: number } = {}): Promise<Result> {
  if (!UUID.test(mailbox)) return { error: "Mailbox not found." };
  const r = await member(slug, "owner");
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_outreach_warmup", {
    mailbox,
    enabled_in: enabled,
    consent_in: opts.consent ?? null,
    slow_in: opts.slow ?? null,
    target_in: opts.target ?? null,
  });
  if (error) return { error: userMessage(error, "Couldn't change warm-up. Try again.") };
  refresh();
  return { ok: true, message: enabled ? "Warm-up is on" : "Warm-up is off" };
}

/** Removes a mailbox (owners). Campaigns waiting for approval with it go back to draft. */
export async function removeMailbox(slug: string, mailbox: string): Promise<Result> {
  if (!UUID.test(mailbox)) return { error: "Mailbox not found." };
  const r = await member(slug, "owner");
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_outreach_mailbox", { mailbox });
  if (error) return { error: userMessage(error, "Couldn't remove the mailbox. Try again.") };
  refresh();
  return { ok: true, message: "Mailbox removed" };
}

/**
 * Adds climbOS managed sending mailboxes to the workspace (owners): free
 * mailboxes from climbOS's pool join the ones campaigns can send from. They
 * send only for campaigns a person approves, like every other mailbox.
 */
export async function addManagedMailboxes(slug: string, count: number): Promise<Result> {
  const n = Math.trunc(Number(count));
  if (!Number.isFinite(n) || n < 1 || n > 20) return { error: "Choose 1 to 20 mailboxes." };
  const r = await member(slug, "owner");
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("use_managed_mailboxes", { ws: r.ws.id, how_many: n });
  if (error) return { error: userMessage(error, "Couldn't add climbOS mailboxes. Try again.") };
  refresh();
  const added = Number(data ?? 0);
  return { ok: true, message: added === 1 ? "1 climbOS mailbox added" : `${added} climbOS mailboxes added` };
}

/** Starts an inbox placement test from one mailbox. */
export async function startPlacementTest(slug: string, mailbox: string): Promise<Result> {
  if (!UUID.test(mailbox)) return { error: "Mailbox not found." };
  const r = await member(slug, "editor");
  if (!r.ws) return { error: r.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("start_outreach_placement_test", { mailbox });
  if (error) return { error: userMessage(error, "Couldn't start the test. Try again.") };
  refresh();
  return { ok: true, message: "Placement test started. Results show on Deliverability in about 30 minutes." };
}
