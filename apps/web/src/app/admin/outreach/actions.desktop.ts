// Desktop twin of admin/outreach/actions.ts (docs/stage4-conversion.md, "Actions").
//
// Suppressions, limits and "Check now" call one admin_* function with the
// person's session: the originals run as they are. The bridge token and pool
// mailbox passwords are sealed by the engine with the team's key
// (/__climbos/admin/seal, Owners and Admins only); the window then saves the
// ciphertext with the same admin_* function, so the database checks the role
// and writes the audit log as before.
import { refresh } from "next/cache";
import { bridgeTokenProblem, bridgeUrlProblem } from "@climbos/leads/outreach";
import { EngineError, engineApi } from "@/desktop/data/engine";
import { createClient, currentUser } from "@/lib/supabase/server";
import type { FormState } from "@/app/actions";

export const DESKTOP_AS_IS = ["saveOutreachLimits", "addPlatformSuppression", "removePlatformSuppression", "checkOutreachNow"] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READABLE = new Set(["42501", "P0001", "P0002", "22023", "23505", "23514"]);
const text = (fd: FormData, key: string, max = 500) => String(fd.get(key) ?? "").trim().slice(0, max);

function int(fd: FormData, key: string): number | null {
  const raw = text(fd, key, 10);
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) ? n : NaN;
}

async function sealed(value: string): Promise<string | { error: string }> {
  try {
    return (await engineApi<{ sealed: string }>("/__climbos/admin/seal", { value })).sealed;
  } catch (e) {
    return { error: e instanceof EngineError ? e.message : "climbOS couldn't save the secret. Please try again." };
  }
}

async function run(fn: string, args: Record<string, unknown>, ok: string): Promise<FormState> {
  if (!(await currentUser())) return { error: "Sign in first." };
  const { error } = await (await createClient()).rpc(fn, args);
  if (error) return { error: error.code && READABLE.has(error.code) ? error.message : "That didn't work. Please try again." };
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
    const s = await sealed(JSON.stringify({ url, token }));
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

export async function savePoolMailbox(_: FormState, fd: FormData): Promise<FormState> {
  const id = text(fd, "id", 60);
  if (id && !UUID.test(id)) return { error: "Mailbox not found." };
  const password = String(fd.get("password") ?? "").slice(0, 256);
  let ciphertext: string | null = null;
  if (password.trim()) {
    const s = await sealed(password.trim());
    if (typeof s !== "string") return s;
    ciphertext = s;
  }
  const ports = { smtp: int(fd, "smtp_port"), imap: int(fd, "imap_port") };
  if (Number.isNaN(ports.smtp) || Number.isNaN(ports.imap)) return { error: "Ports are whole numbers." };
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
      daily_cap_in: int(fd, "daily_cap"),
      warmup_stage_in: int(fd, "warmup_stage"),
      status_in: text(fd, "status", 20) || "active",
    },
    id ? (ciphertext ? "Saved. Press Check now to sign in with the new password (nothing is sent)." : "Saved.") : "Mailbox added. Press Check now to sign in to it (nothing is sent).",
  );
}
