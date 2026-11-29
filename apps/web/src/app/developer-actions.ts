"use server";

import { refresh } from "next/cache";
import { checkWebhookUrl } from "@climbos/webhooks";
import { API_SCOPES, WEBHOOK_EVENTS } from "@/lib/api/spec";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

// Developers page: API keys and webhook endpoints. Owners only; the database
// functions check that again (create_api_key, revoke_api_key,
// create_webhook_endpoint, send_test_webhook, webhook_endpoint_secret).

export type DevFormState = { error?: string; ok?: string; secret?: string } | undefined;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (fd: FormData, key: string, max = 500) => String(fd.get(key) ?? "").trim().slice(0, max);

async function ownerWorkspace(fd: FormData) {
  const ws = await workspaceBySlug(text(fd, "slug", 60));
  if (!ws) return { error: "Workspace not found." } as const;
  if (ws.role !== "owner") return { error: "Only owners can manage API keys and webhooks." } as const;
  return { ws } as const;
}

export async function createApiKey(_: DevFormState, fd: FormData): Promise<DevFormState> {
  const found = await ownerWorkspace(fd);
  if ("error" in found) return { error: found.error };
  const name = text(fd, "name", 80);
  if (!name) return { error: "Give the key a name, such as the tool that will use it." };
  const allowed = new Set<string>(API_SCOPES);
  const scopes = fd.getAll("scopes").map(String).filter((s) => allowed.has(s));
  if (scopes.length === 0) return { error: "Choose at least one permission." };
  const days = Number(text(fd, "expires", 5));
  const expires = Number.isInteger(days) && days > 0 ? days : null;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_api_key", { ws: found.ws.id, key_name: name, key_scopes: scopes, expires_in_days: expires });
  if (error) return { error: error.code === "P0001" || error.code === "22023" ? error.message : "We couldn't create the key. Please try again." };
  const row = (data as { key: string }[] | null)?.[0];
  if (!row) return { error: "We couldn't create the key. Please try again." };
  refresh();
  return { ok: `Key "${name}" created. Copy it now: it won't be shown again.`, secret: row.key };
}

export async function revokeApiKey(fd: FormData): Promise<void> {
  const found = await ownerWorkspace(fd);
  const id = text(fd, "id", 40);
  if ("error" in found || !UUID.test(id)) return;
  const supabase = await createClient();
  await supabase.rpc("revoke_api_key", { key_id: id });
  refresh();
}

export async function createWebhookEndpoint(_: DevFormState, fd: FormData): Promise<DevFormState> {
  const found = await ownerWorkspace(fd);
  if ("error" in found) return { error: found.error };
  const url = text(fd, "url", 2000);
  const problem = checkWebhookUrl(url);
  if (problem) return { error: problem };
  const allowed = new Set<string>(WEBHOOK_EVENTS);
  const picked = fd.getAll("events").map(String).filter((e) => allowed.has(e));
  const events = picked.length === 0 || picked.length === WEBHOOK_EVENTS.length ? ["*"] : picked;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_webhook_endpoint", {
    ws: found.ws.id,
    endpoint_url: url,
    endpoint_events: events,
    endpoint_description: text(fd, "description", 200) || null,
  });
  if (error) return { error: error.code === "P0001" || error.code === "22023" ? error.message : "We couldn't add the endpoint. Please try again." };
  const row = (data as { secret: string }[] | null)?.[0];
  refresh();
  return { ok: "Endpoint added. Use this signing secret to verify deliveries.", secret: row?.secret };
}

export async function setWebhookEndpointEnabled(fd: FormData): Promise<void> {
  const found = await ownerWorkspace(fd);
  const id = text(fd, "id", 40);
  if ("error" in found || !UUID.test(id)) return;
  const supabase = await createClient();
  await supabase
    .from("webhook_endpoints")
    .update({ enabled: text(fd, "enabled", 5) === "true", updated_at: new Date().toISOString() })
    .eq("workspace_id", found.ws.id)
    .eq("id", id);
  refresh();
}

export async function deleteWebhookEndpoint(fd: FormData): Promise<void> {
  const found = await ownerWorkspace(fd);
  const id = text(fd, "id", 40);
  if ("error" in found || !UUID.test(id)) return;
  const supabase = await createClient();
  await supabase.from("webhook_endpoints").delete().eq("workspace_id", found.ws.id).eq("id", id);
  refresh();
}

export async function sendTestWebhook(_: DevFormState, fd: FormData): Promise<DevFormState> {
  const found = await ownerWorkspace(fd);
  if ("error" in found) return { error: found.error };
  const id = text(fd, "id", 40);
  if (!UUID.test(id)) return { error: "Endpoint not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("send_test_webhook", { endpoint: id });
  if (error) return { error: error.code === "P0001" ? error.message : "We couldn't queue the test event." };
  refresh();
  return { ok: "Test event queued. The background worker sends it within a minute; check Recent deliveries." };
}

export async function revealWebhookSecret(_: DevFormState, fd: FormData): Promise<DevFormState> {
  const found = await ownerWorkspace(fd);
  if ("error" in found) return { error: found.error };
  const id = text(fd, "id", 40);
  if (!UUID.test(id)) return { error: "Endpoint not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("webhook_endpoint_secret", { endpoint: id });
  if (error || typeof data !== "string") return { error: "We couldn't load the secret." };
  return { secret: data };
}
