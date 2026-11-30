"use server";

import { refresh } from "next/cache";
import { expireAfterAdminWrite } from "@/lib/platform-cache";
import { checkWebhookUrl } from "@climbos/webhooks";
import { API_SCOPES, WEBHOOK_EVENTS } from "@/lib/api/spec";
import { isOwnKeyProvider, last4, OWN_KEY_PROVIDERS, verifyAiKey } from "@/lib/ai-features";
import { adminRole, platformSecret } from "@/lib/admin";
import { seal } from "@/lib/secrets";
import { normaliseDomain, normaliseLocalPart, resendDomains } from "@/lib/sending-domains";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, currentUser } from "@/lib/supabase/server";

// Staff tools for one workspace: API keys and webhooks, AI, sending domain.
// Each calls an admin_* function from 20261129290000_admin_scope.sql with the
// staff member's own session; the database checks they are staff (an owner
// for anything that creates or reveals a credential) and writes the platform
// audit log. These checks validate input, and actions that call an outside
// service first (AI key check, Resend) check the owner role here before it.

export type SetupState = { error?: string; ok?: string; secret?: string } | undefined;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Errors the database raises on purpose carry plain-language messages.
const READABLE = new Set(["42501", "P0001", "P0002", "22023"]);

const text = (fd: FormData, key: string, max = 500) => String(fd.get(key) ?? "").trim().slice(0, max);
const uuid = (fd: FormData, key: string) => {
  const v = text(fd, key, 60);
  return UUID.test(v) ? v : null;
};

type Rpc = { data: unknown; error: { code?: string; message: string } | null };

async function rpc(fn: string, args: Record<string, unknown>): Promise<Rpc | { error: { code: string; message: string }; data: null }> {
  if (!(await currentUser())) return { data: null, error: { code: "42501", message: "Sign in first." } };
  const supabase = await createClient();
  return (await supabase.rpc(fn, args)) as Rpc;
}

/**
 * Platform owners only, checked before anything leaves this server (an AI provider
 * or Resend call), so nobody else can use climbOS to probe keys or domains. The
 * database checks the role again inside each admin_* function.
 */
async function ownerOnly(): Promise<SetupState | null> {
  if (!(await currentUser())) return { error: "Sign in first." };
  return (await adminRole()) === "owner" ? null : { error: "Only platform owners can do this." };
}

function failed(error: { code?: string; message: string }, fallback = "That didn't work. Please try again."): SetupState {
  return { error: error.code && READABLE.has(error.code) ? error.message : fallback };
}

async function run(fn: string, args: Record<string, unknown>, ok: string): Promise<SetupState> {
  const { error } = await rpc(fn, args);
  if (error) return failed(error);
  refresh();
  return { ok };
}

// ---------------------------------------------------------------------------
// API keys and webhooks
// ---------------------------------------------------------------------------

export async function createWorkspaceApiKey(_: SetupState, fd: FormData): Promise<SetupState> {
  const ws = uuid(fd, "ws");
  if (!ws) return { error: "Workspace not found." };
  const name = text(fd, "name", 80);
  if (!name) return { error: "Give the key a name, such as the tool that will use it." };
  const allowed = new Set<string>(API_SCOPES);
  const scopes = fd.getAll("scopes").map(String).filter((s) => allowed.has(s));
  if (!scopes.length) return { error: "Choose at least one permission." };
  const days = Number(text(fd, "expires", 5));
  const { data, error } = await rpc("admin_create_api_key", { ws, key_name: name, key_scopes: scopes, expires_in_days: Number.isInteger(days) && days > 0 ? days : null });
  if (error) return failed(error, "We couldn't create the key. Please try again.");
  const row = (data as { key: string }[] | null)?.[0];
  if (!row) return { error: "We couldn't create the key. Please try again." };
  refresh();
  return { ok: `Key “${name}” created. Copy it now and pass it on securely: it won't be shown again.`, secret: row.key };
}

export async function revokeWorkspaceApiKey(_: SetupState, fd: FormData): Promise<SetupState> {
  const id = uuid(fd, "id");
  if (!id) return { error: "Key not found." };
  return run("admin_revoke_api_key", { key_id: id }, "Key revoked.");
}

export async function createWorkspaceWebhook(_: SetupState, fd: FormData): Promise<SetupState> {
  const ws = uuid(fd, "ws");
  if (!ws) return { error: "Workspace not found." };
  const url = text(fd, "url", 2000);
  const problem = checkWebhookUrl(url);
  if (problem) return { error: problem };
  const allowed = new Set<string>(WEBHOOK_EVENTS);
  const picked = fd.getAll("events").map(String).filter((e) => allowed.has(e));
  const events = picked.length === 0 || picked.length === WEBHOOK_EVENTS.length ? ["*"] : picked;
  const { data, error } = await rpc("admin_create_webhook_endpoint", {
    ws,
    endpoint_url: url,
    endpoint_events: events,
    endpoint_description: text(fd, "description", 200) || null,
  });
  if (error) return failed(error, "We couldn't add the endpoint. Please try again.");
  const row = (data as { secret: string }[] | null)?.[0];
  refresh();
  return { ok: "Endpoint added. This is its signing secret for verifying deliveries.", secret: row?.secret };
}

export async function setWorkspaceWebhookEnabled(_: SetupState, fd: FormData): Promise<SetupState> {
  const id = uuid(fd, "id");
  if (!id) return { error: "Endpoint not found." };
  const enabled = text(fd, "enabled", 5) === "true";
  return run("admin_set_webhook_endpoint_enabled", { endpoint: id, make_enabled: enabled }, enabled ? "Endpoint on." : "Endpoint paused.");
}

export async function deleteWorkspaceWebhook(_: SetupState, fd: FormData): Promise<SetupState> {
  const id = uuid(fd, "id");
  if (!id) return { error: "Endpoint not found." };
  return run("admin_delete_webhook_endpoint", { endpoint: id }, "Endpoint deleted.");
}

export async function sendWorkspaceTestWebhook(_: SetupState, fd: FormData): Promise<SetupState> {
  const id = uuid(fd, "id");
  if (!id) return { error: "Endpoint not found." };
  return run("admin_send_test_webhook", { endpoint: id }, "Test event queued. The worker sends it within a minute.");
}

export async function revealWorkspaceWebhookSecret(_: SetupState, fd: FormData): Promise<SetupState> {
  const id = uuid(fd, "id");
  if (!id) return { error: "Endpoint not found." };
  const { data, error } = await rpc("admin_webhook_endpoint_secret", { endpoint: id });
  if (error) return failed(error, "We couldn't load the secret.");
  return typeof data === "string" ? { secret: data } : { error: "We couldn't load the secret." };
}

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------

export async function saveWorkspaceAiKey(_: SetupState, fd: FormData): Promise<SetupState> {
  const ws = uuid(fd, "ws");
  if (!ws) return { error: "Workspace not found." };
  const provider = text(fd, "provider", 40);
  if (!isOwnKeyProvider(provider)) return { error: "Choose a provider." };
  const key = String(fd.get("key") ?? "").trim();
  const denied = await ownerOnly();
  if (denied) return denied;
  const problem = await verifyAiKey(provider, key);
  if (problem) return { error: problem };
  let sealed: string;
  try {
    sealed = seal(key);
  } catch {
    return { error: "CONNECTIONS_KEY isn't set on this deployment, so keys can't be stored. See Platform status." };
  }
  return run("admin_save_ai_key", { ws, provider_in: provider, label: OWN_KEY_PROVIDERS[provider].label, secret: sealed, last4: last4(key) }, "Key saved. This workspace's AI now runs on it and uses no credits.");
}

export async function removeWorkspaceAiKey(_: SetupState, fd: FormData): Promise<SetupState> {
  const ws = uuid(fd, "ws");
  if (!ws) return { error: "Workspace not found." };
  return run("admin_remove_ai_key", { ws }, "Key removed. AI uses included credits again.");
}

export async function setWorkspaceAiCap(_: SetupState, fd: FormData): Promise<SetupState> {
  const ws = uuid(fd, "ws");
  if (!ws) return { error: "Workspace not found." };
  const raw = text(fd, "cap", 10).replace(/[,\s]/g, "");
  const cap = raw === "" ? null : Number(raw);
  if (cap !== null && (!Number.isInteger(cap) || cap < 0 || cap > 100_000)) return { error: "Use a whole number from 0 to 100,000, or leave it empty for the default." };
  return run("admin_set_ai_daily_cap", { ws, cap }, cap === null ? "Daily limit reset to the default." : `Daily limit set to ${cap.toLocaleString("en-GB")} credits.`);
}

// ---------------------------------------------------------------------------
// Sending domain (Resend)
// ---------------------------------------------------------------------------

/** The Resend key: the deployment's RESEND_API_KEY, else an active platform key. */
async function resend() {
  const key = process.env.RESEND_API_KEY?.trim() || (await platformSecret("resend").catch(() => null));
  return key ? resendDomains(key) : null;
}

export async function addWorkspaceDomain(_: SetupState, fd: FormData): Promise<SetupState> {
  const ws = uuid(fd, "ws");
  if (!ws) return { error: "Workspace not found." };
  const domain = normaliseDomain(text(fd, "domain", 260));
  if (!domain) return { error: "Enter a domain like yourbusiness.com." };
  if (/(^|\.)climbos\.app$/.test(domain)) return { error: "Use the business's own domain." };
  const local = normaliseLocalPart(text(fd, "from_local", 64) || "hello");
  if (!local) return { error: "The address before the @ can use letters, numbers, dots, dashes and underscores." };
  const { data: id, error } = await rpc("admin_add_sending_domain", { ws, domain_in: domain, from_local_in: local });
  if (error || typeof id !== "string") return failed(error ?? { message: "" }, "We couldn't add that domain. Please try again.");
  const api = await resend();
  if (!api) {
    refresh();
    return { ok: `Added ${domain}. Resend isn't configured (see Platform status), so the DNS records shown are the usual outline.` };
  }
  try {
    const d = await api.create(domain);
    const rec = await rpc("admin_record_sending_domain", { domain_id: id, provider_id_in: d.id, status_in: d.status, records_in: d.records });
    if (rec.error) return failed(rec.error);
  } catch (e) {
    console.error("[admin sending-domain] create failed", e instanceof Error ? e.message : e);
    refresh();
    return { error: "Added here, but Resend didn't accept it. Check the domain, remove it and try again." };
  }
  refresh();
  return { ok: `Added ${domain}. Send the DNS records below to the customer, then check again.` };
}

export async function checkWorkspaceDomain(_: SetupState, fd: FormData): Promise<SetupState> {
  const id = uuid(fd, "id");
  if (!id) return { error: "Domain not found." };
  const denied = await ownerOnly();
  if (denied) return denied;
  // The domain and its Resend id come from the database, not the form.
  const admin = createAdminClient();
  if (!admin) return { error: "The server key isn't set on this deployment. See Platform status." };
  const { data: row } = await admin.from("sending_domains").select("domain, provider_id").eq("id", id).maybeSingle();
  if (!row) return { error: "Domain not found." };
  const domain = String(row.domain);
  let providerId = (row.provider_id as string | null) || null;
  const api = await resend();
  if (!api) return { error: "Resend isn't configured on this deployment. See Platform status." };
  try {
    if (!providerId) providerId = (await api.create(domain)).id;
    else await api.verify(providerId);
    const fresh = await api.get(providerId);
    const rec = await rpc("admin_record_sending_domain", { domain_id: id, provider_id_in: providerId, status_in: fresh.status, records_in: fresh.records });
    if (rec.error) return failed(rec.error);
    refresh();
    return fresh.status === "verified"
      ? { ok: `${domain} is verified. The workspace's journeys now send from it.` }
      : { ok: "Not verified yet. DNS changes can take a few hours; check again later." };
  } catch (e) {
    console.error("[admin sending-domain] check failed", e instanceof Error ? e.message : e);
    return { error: "We couldn't check with Resend. Try again in a minute." };
  }
}

export async function removeWorkspaceDomain(_: SetupState, fd: FormData): Promise<SetupState> {
  const id = uuid(fd, "id");
  if (!id) return { error: "Domain not found." };
  const { data, error } = await rpc("admin_remove_sending_domain", { domain_id: id });
  if (error) return failed(error);
  const row = (data as { domain: string; provider_id: string | null }[] | null)?.[0];
  if (row?.provider_id) {
    const api = await resend();
    if (api) await api.remove(row.provider_id).catch((e) => console.error("[admin sending-domain] remove failed", e instanceof Error ? e.message : e));
  }
  refresh();
  return { ok: `Removed ${row?.domain ?? "the domain"}. Journeys send from the shared climbOS domain again.` };
}

// ---------------------------------------------------------------------------
// Platform limits (owners; the database checks the ranges again)
// ---------------------------------------------------------------------------

const whole = (raw: string, min: number, max: number) => {
  const n = Number(raw.replace(/[,\s]/g, ""));
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

export async function saveSendingLimits(_: SetupState, fd: FormData): Promise<SetupState> {
  const journey = whole(text(fd, "journey_daily_cap", 8), 1, 10_000);
  if (journey === null) return { error: "Journey emails a day: a whole number from 1 to 10,000." };
  const outreach = whole(text(fd, "outreach_daily_max", 8), 1, 100);
  if (outreach === null) return { error: "Outreach a day: a whole number from 1 to 100." };
  const start = whole(text(fd, "quiet_start", 2), 0, 23);
  const end = whole(text(fd, "quiet_end", 2), 0, 23);
  if (start === null || end === null) return { error: "Quiet hours are whole hours from 0 to 23." };
  for (const [key, value] of [
    ["journey_daily_cap", journey],
    ["outreach_daily_max", outreach],
    ["quiet_hours_default", { start, end }],
  ] as const) {
    const { error } = await rpc("admin_set_setting", { key_in: key, value_in: value });
    if (error) return failed(error);
    expireAfterAdminWrite("admin_set_setting");
  }
  refresh();
  return { ok: "Limits saved. They apply to every workspace." };
}
