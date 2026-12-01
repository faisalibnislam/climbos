"use server";

import { refresh } from "next/cache";
import { expireAfterAdminWrite } from "@/lib/platform-cache";
import { bridgeTokenProblem, bridgeUrlProblem } from "@climbos/leads/outreach";
import type { FormState } from "@/app/actions";
import { seal } from "@/lib/secrets";
import { createClient, currentUser } from "@/lib/supabase/server";

// Staff actions for climbOS managed sending. Each calls a database function in
// the signed-in person's own session; the database checks they are an Owner or
// Admin and writes the platform audit log. Secrets (pool mailbox app passwords;
// the old OpenOutreach bridge token, no longer used) are sealed here with
// CONNECTIONS_KEY before they leave the server, and never come back to a page.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READABLE = new Set(["42501", "P0001", "P0002", "22023", "23505", "23514"]);

const text = (fd: FormData, key: string, max = 500) => String(fd.get(key) ?? "").trim().slice(0, max);

function int(fd: FormData, key: string): number | null {
  const raw = text(fd, key, 10);
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) ? n : NaN;
}

function sealed(value: string): string | { error: string } {
  try {
    return seal(value);
  } catch {
    return { error: "CONNECTIONS_KEY isn't set on the web app, so secrets can't be saved." };
  }
}

async function run(fn: string, args: Record<string, unknown>, ok: string): Promise<FormState> {
  if (!(await currentUser())) return { error: "Sign in first." };
  const supabase = await createClient();
  const { error } = await supabase.rpc(fn, args);
  if (error) return { error: error.code && READABLE.has(error.code) ? error.message : "That didn't work. Please try again." };
  // Limits are cached for customer pages (lib/platform-cache.ts): expire them now.
  expireAfterAdminWrite(fn);
  refresh();
  return { ok };
}

export async function saveOutreachService(_: FormState, fd: FormData): Promise<FormState> {
  const enabled = fd.get("enabled") === "on";
  if (fd.get("clear") === "on") {
    return run("admin_set_outreach_service", { enabled_in: false, bridge_ciphertext_in: null, bridge_label_in: null, clear_bridge: true }, "Bridge removed. Managed sending is off.");
  }
  const url = text(fd, "url", 300).replace(/\/+$/, "");
  const token = text(fd, "token", 300);
  let ciphertext: string | null = null;
  let label: string | null = null;
  if (url || token) {
    const problem = bridgeUrlProblem(url) ?? bridgeTokenProblem(token);
    if (problem) return { error: problem };
    const s = sealed(JSON.stringify({ url, token }));
    if (typeof s !== "string") return s;
    ciphertext = s;
    label = new URL(url).host;
  }
  return run(
    "admin_set_outreach_service",
    { enabled_in: enabled, bridge_ciphertext_in: ciphertext, bridge_label_in: label, clear_bridge: false },
    ciphertext ? "Bridge saved. The worker checks it within 10 minutes, or press Check now." : enabled ? "Saved." : "Saved. Managed sending is off.",
  );
}

export async function saveOutreachLimits(_: FormState, fd: FormData): Promise<FormState> {
  const def = int(fd, "default");
  const max = int(fd, "max");
  if (!def || !max || Number.isNaN(def) || Number.isNaN(max)) return { error: "Daily limits are whole numbers from 1 to 100." };
  return run("admin_set_outreach_limits", { default_in: def, max_in: max }, "Limits saved.");
}

export async function savePoolMailbox(_: FormState, fd: FormData): Promise<FormState> {
  const id = text(fd, "id", 60);
  if (id && !UUID.test(id)) return { error: "Mailbox not found." };
  const password = String(fd.get("password") ?? "").slice(0, 256);
  let ciphertext: string | null = null;
  if (password.trim()) {
    const s = sealed(password.trim());
    if (typeof s !== "string") return s;
    ciphertext = s;
  }
  const ports = { smtp: int(fd, "smtp_port"), imap: int(fd, "imap_port") };
  if (Number.isNaN(ports.smtp) || Number.isNaN(ports.imap)) return { error: "Ports are whole numbers." };
  const cap = int(fd, "daily_cap");
  const stage = int(fd, "warmup_stage");
  return run(
    "admin_save_pool_mailbox",
    {
      id_in: id || null,
      address_in: text(fd, "address", 320) || null,
      display_in: text(fd, "display_name", 120) || null,
      password_ciphertext_in: ciphertext,
      smtp_host_in: text(fd, "smtp_host", 253) || null,
      smtp_port_in: ports.smtp,
      imap_host_in: text(fd, "imap_host", 253) || null,
      imap_port_in: ports.imap,
      daily_cap_in: cap,
      warmup_stage_in: stage,
      status_in: text(fd, "status", 20) || "active",
    },
    id ? (ciphertext ? "Saved. Press Check now to sign in with the new password (nothing is sent)." : "Saved.") : "Mailbox added. Press Check now to sign in to it (nothing is sent).",
  );
}

export async function addPlatformSuppression(_: FormState, fd: FormData): Promise<FormState> {
  return run("admin_add_platform_suppression", { value_in: text(fd, "value", 320), reason_in: text(fd, "reason", 200) || null }, "Added. No climbOS outreach will email it.");
}

export async function removePlatformSuppression(_: FormState, fd: FormData): Promise<FormState> {
  return run("admin_remove_platform_suppression", { value_in: text(fd, "value", 320) }, "Removed.");
}

export async function checkOutreachNow(): Promise<FormState> {
  if (!(await currentUser())) return { error: "Sign in first." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_outreach_check_now");
  if (error) return { error: error.code && READABLE.has(error.code) ? error.message : "That didn't work. Please try again." };
  return data === true ? { ok: "Checking sign-ins and DNS (nothing is sent). Refresh in a minute." } : { error: "The background worker hasn't started yet, so nothing can check the mailboxes." };
}
