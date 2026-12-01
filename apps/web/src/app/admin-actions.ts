"use server";

import { refresh } from "next/cache";
import { expireAfterAdminWrite } from "@/lib/platform-cache";
import { createClient, currentUser } from "@/lib/supabase/server";
import { seal } from "@/lib/secrets";
import type { FormState } from "@/app/actions";
import type { SaveResult } from "@/lib/autosave";
import { PLANS, PROVIDERS } from "@/app/admin/constants";

// Staff admin actions. Each one calls a database function with the signed-in
// person's own session; the database checks they are staff (and an owner where
// needed) and writes the audit entry. The checks here only validate input.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Errors the database raises on purpose carry plain-language messages.
const READABLE = new Set(["42501", "P0001", "P0002", "22023", "23505", "23514"]);

function text(fd: FormData, key: string, max = 500): string {
  return String(fd.get(key) ?? "").trim().slice(0, max);
}

function id(fd: FormData, key = "id"): string | null {
  const v = text(fd, key, 60);
  return UUID.test(v) ? v : null;
}

async function run(fn: string, args: Record<string, unknown>, ok: string): Promise<FormState> {
  if (!(await currentUser())) return { error: "Sign in first." };
  const supabase = await createClient();
  const { error } = await supabase.rpc(fn, args);
  if (error) {
    return { error: error.code && READABLE.has(error.code) ? error.message : "That didn't work. Please try again." };
  }
  // Settings and platform keys are cached for customer pages (lib/platform-cache.ts): expire them now.
  expireAfterAdminWrite(fn);
  refresh();
  return { ok };
}

export async function claimFirstAdmin(): Promise<FormState> {
  return run("claim_first_admin", {}, "You're now the team's Owner.");
}

// ---------------------------------------------------------------------------
// Users and workspaces
// ---------------------------------------------------------------------------

export async function setUserSuspended(_: FormState, fd: FormData): Promise<FormState> {
  const target = id(fd);
  if (!target) return { error: "User not found." };
  const suspend = text(fd, "suspend", 5) === "true";
  // Suspending yourself would lock you out of the console you'd need to undo it.
  if (suspend && (await currentUser())?.id === target) return { error: "You can't suspend your own account." };
  return run("admin_set_user_suspended", { target, suspend, reason: text(fd, "reason", 300) || null }, suspend ? "User suspended." : "User restored.");
}

export async function setWorkspaceSuspended(_: FormState, fd: FormData): Promise<FormState> {
  const ws = id(fd);
  if (!ws) return { error: "Workspace not found." };
  const suspend = text(fd, "suspend", 5) === "true";
  return run(
    "admin_set_workspace_suspended",
    { ws, suspend, reason: text(fd, "reason", 300) || null },
    suspend ? "Workspace suspended. It's read-only now." : "Workspace restored.",
  );
}

export async function setPlan(_: FormState, fd: FormData): Promise<FormState> {
  const ws = id(fd);
  if (!ws) return { error: "Workspace not found." };
  const plan = text(fd, "plan", 20);
  if (!(PLANS as readonly string[]).includes(plan)) return { error: "Choose a plan." };
  const rawUntil = text(fd, "free_until", 20);
  let freeUntil: string | null = null;
  if (rawUntil) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawUntil)) return { error: "Enter the free-until date as a date." };
    const d = new Date(`${rawUntil}T23:59:59Z`);
    if (Number.isNaN(d.getTime())) return { error: "Enter the free-until date as a date." };
    if (d.getTime() <= Date.now()) return { error: "Pick a free-until date in the future." };
    freeUntil = d.toISOString();
  }
  return run("admin_set_plan", { ws, new_plan: plan, free_until: freeUntil, note: text(fd, "note", 300) || null }, "Plan changed.");
}

export async function adjustCredits(_: FormState, fd: FormData): Promise<FormState> {
  const ws = id(fd);
  if (!ws) return { error: "Workspace not found." };
  const raw = text(fd, "amount", 12).replace(/[,\s]/g, "");
  if (!/^-?\d+$/.test(raw)) return { error: "Enter a whole number. Use a minus sign to remove credits." };
  const amount = Number(raw);
  if (amount === 0 || Math.abs(amount) > 10_000_000) return { error: "Enter a number between 1 and 10,000,000 (or the negative)." };
  return run(
    "admin_adjust_credits",
    { ws, amount, note: text(fd, "note", 300) || null, ref: null },
    amount > 0 ? `Granted ${amount.toLocaleString("en-GB")} credits.` : `Removed ${Math.abs(amount).toLocaleString("en-GB")} credits.`,
  );
}

// ---------------------------------------------------------------------------
// Platform API keys (owners only; the database enforces it)
// ---------------------------------------------------------------------------

/** Slots holding a phrase, not a token: the SEC contact is an app name and an email ("climbOS ops@example.com"). */
const PHRASE_SLOTS = new Set(["sec_user_agent"]);

function sealKey(raw: string, provider = ""): { sealed: string; last4: string } | { error: string } {
  if (PHRASE_SLOTS.has(provider)) {
    if (!/\S+@\S+\.\S+/.test(raw)) return { error: "Add your app name and a contact email, e.g. climbOS ops@example.com." };
  } else {
    if (raw.length < 8) return { error: "That key looks too short. Paste the whole key." };
    if (/\s/.test(raw)) return { error: "Keys don't contain spaces. Check what you pasted." };
  }
  try {
    return { sealed: seal(raw), last4: raw.slice(-4) };
  } catch {
    return { error: "The server can't encrypt keys yet. Set CONNECTIONS_KEY in its environment first." };
  }
}

export async function addSecret(_: FormState, fd: FormData): Promise<FormState> {
  const provider = text(fd, "provider", 40);
  if (!PROVIDERS.some((p) => p.value === provider)) return { error: "Choose a provider." };
  const label = text(fd, "label", 80);
  if (!label) return { error: "Give the key a label, such as Production." };
  const s = sealKey(text(fd, "key", 1000), provider);
  if ("error" in s) return s;
  return run("admin_add_secret", { provider_in: provider, label_in: label, ciphertext_in: s.sealed, last4_in: s.last4 }, "Key saved.");
}

export async function rotateSecret(_: FormState, fd: FormData): Promise<FormState> {
  const sid = id(fd);
  if (!sid) return { error: "Key not found." };
  const s = sealKey(text(fd, "key", 1000), text(fd, "provider", 40));
  if ("error" in s) return s;
  return run("admin_rotate_secret", { secret_id: sid, ciphertext_in: s.sealed, last4_in: s.last4 }, "Key replaced.");
}

export async function setSecretActive(_: FormState, fd: FormData): Promise<FormState> {
  const sid = id(fd);
  if (!sid) return { error: "Key not found." };
  const active = text(fd, "active", 5) === "true";
  return run("admin_set_secret_active", { secret_id: sid, make_active: active }, active ? "Key turned on." : "Key turned off.");
}

// ---------------------------------------------------------------------------
// Settings and admins (owners only)
// ---------------------------------------------------------------------------

export async function saveSetting(_: FormState, fd: FormData): Promise<FormState> {
  const key = text(fd, "key", 63);
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(key)) return { error: "Use lowercase letters, numbers and underscores for the name." };
  const raw = text(fd, "value", 20000);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { error: "The value must be valid JSON, for example true, 100 or {\"pro\": 5000}." };
  }
  return run("admin_set_setting", { key_in: key, value_in: value }, "Setting saved.");
}

// ---------------------------------------------------------------------------
// Sending limits: one form for every daily limit and the quiet hours
// ---------------------------------------------------------------------------

function wholeIn(fd: FormData, key: string, min: number, max: number): number | null {
  const raw = text(fd, key, 8);
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return n >= min && n <= max ? n : null;
}

export async function saveAllSendingLimits(_: FormState, fd: FormData): Promise<FormState> {
  const journey = wholeIn(fd, "journey_daily_cap", 1, 10_000);
  if (journey === null) return { error: "Journey emails a day: a whole number from 1 to 10,000." };
  const outreachDefault = wholeIn(fd, "outreach_daily_default", 1, 100);
  const outreachMax = wholeIn(fd, "outreach_daily_max", 1, 100);
  if (outreachDefault === null || outreachMax === null) return { error: "Outreach limits: whole numbers from 1 to 100." };
  if (outreachDefault > outreachMax) return { error: "The outreach default can't be more than the maximum." };
  const start = wholeIn(fd, "quiet_start", 0, 23);
  const end = wholeIn(fd, "quiet_end", 0, 23);
  if (start === null || end === null) return { error: "Quiet hours are whole hours from 0 to 23." };
  if (!(await currentUser())) return { error: "Sign in first." };
  const supabase = await createClient();
  const steps: [string, Record<string, unknown>][] = [
    ["admin_set_setting", { key_in: "journey_daily_cap", value_in: journey }],
    ["admin_set_setting", { key_in: "quiet_hours_default", value_in: { start, end } }],
    ["admin_set_outreach_limits", { default_in: outreachDefault, max_in: outreachMax }],
  ];
  for (const [fn, args] of steps) {
    const { error } = await supabase.rpc(fn, args);
    if (error) return { error: error.code && READABLE.has(error.code) ? error.message : "That didn't work. Please try again." };
    expireAfterAdminWrite(fn);
  }
  refresh();
  return { ok: "Limits saved. They apply to every workspace." };
}

// ---------------------------------------------------------------------------
// Invite-only access: demo requests and allowed emails
// ---------------------------------------------------------------------------

export async function handleDemoRequest(_: FormState, fd: FormData): Promise<FormState> {
  const req = id(fd);
  if (!req) return { error: "Request not found." };
  const approve = text(fd, "approve", 5) === "true";
  return run(
    "admin_handle_demo_request",
    { req, approve },
    approve ? "Approved. They can sign in with Google using that email now." : "Declined.",
  );
}

export async function allowSignup(_: FormState, fd: FormData): Promise<FormState> {
  const email = text(fd, "email", 254).toLowerCase();
  if (!EMAIL.test(email)) return { error: "Enter a valid email address." };
  return run("admin_allow_signup", { email_in: email, note_in: text(fd, "note", 300) || null }, `${email} can sign in now.`);
}

export async function removeAllowedSignup(_: FormState, fd: FormData): Promise<FormState> {
  const email = text(fd, "email", 254).toLowerCase();
  if (!EMAIL.test(email)) return { error: "Email not found." };
  return run("admin_remove_allowed_signup", { email_in: email }, "Removed from the list.");
}

// ---------------------------------------------------------------------------
// Admin › Data sources: each workspace's daily Reddit and LinkedIn search cap (autosaved)
// ---------------------------------------------------------------------------

export async function setMentionCap(workspaceId: string, cap: number): Promise<SaveResult> {
  if (!UUID.test(workspaceId)) return { error: "Workspace not found." };
  if (!Number.isInteger(cap) || cap < 0 || cap > 500) return { error: "Use a whole number from 0 to 500." };
  const r = await run("admin_set_mention_cap", { ws: workspaceId, cap }, "Saved.");
  return r?.error ? { error: r.error } : { ok: true };
}

/** Admin › Data sources "Run now": queues the source's task once (admin_run_source refuses while one is going, or when off or keyless). */
export async function runSourceNow(source: string): Promise<{ run?: import("@/lib/data-sources").SourceRun; error?: string }> {
  if (!/^[a-z_]{1,40}$/.test(source)) return { error: "Unknown source." };
  if (!(await currentUser())) return { error: "Sign in first." };
  const supabase = await createClient();
  const asked = Date.now();
  const { error } = await supabase.rpc("admin_run_source", { src: source });
  if (error) return { error: error.code && READABLE.has(error.code) ? error.message : "It couldn't start. Please try again." };
  // The run this press queued, whatever its state: one with nothing to check (say, no US companies for SEC EDGAR)
  // can already be done by the time it's read, and the page shows that result instead of asking for a reload.
  const runs = await sourceRuns();
  const run = runs
    .filter((r) => r.source === source && Date.parse(r.created_at) >= asked - 60_000)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  return run ? { run } : { error: "It was queued, but its progress isn't showing yet. It will appear here in a moment." };
}

/** The latest run of each source task in the last week (Owner and Admins). */
export async function sourceRuns(): Promise<import("@/lib/data-sources").SourceRun[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_source_runs");
  if (error) throw new Error(error.code && READABLE.has(error.code) ? error.message : "The runs couldn't be read.");
  return (data ?? []) as import("@/lib/data-sources").SourceRun[];
}
