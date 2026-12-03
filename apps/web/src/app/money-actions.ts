"use server";

import { refresh } from "next/cache";
import { syncDoneMessage, syncStore } from "@climbos/commerce/sync";
import { commerceApps } from "@/lib/commerce-connect";
import { commerceStorePort } from "@/lib/commerce-store";
import { userMessage } from "@/lib/db-errors";
import { workerEnabled } from "@/lib/jobs";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { isCommerceProvider, PROVIDER_LABELS, type CommerceSettings } from "@/lib/money";
import type { FormState } from "./actions";

const text = (fd: FormData, k: string, max = 400) => String(fd.get(k) ?? "").trim().slice(0, max);

/** With the worker on, the sync runs there and the page follows the job request. */
export type SyncState = (NonNullable<FormState> & { requestId?: string }) | undefined;

/**
 * Pulls the last 12 months of orders, products and customers and writes
 * daily facts (syncStore in @climbos/commerce/sync). With WORKER_ENABLED=true
 * the worker runs the same sync (commerce_sync job) as the person who asked.
 */
export async function syncCommerce(_: SyncState, fd: FormData): Promise<SyncState> {
  const ws = await workspaceBySlug(text(fd, "slug"));
  if (!ws || ws.role === "viewer") return { error: "Only people on the team can sync." };
  const id = text(fd, "id");
  const supabase = await createClient();
  const { data: conn } = await supabase
    .from("connections")
    .select("id, provider, settings, status, external_id, account_label, scopes")
    .eq("id", id)
    .eq("workspace_id", ws.id)
    .maybeSingle();
  if (!conn || !isCommerceProvider(conn.provider)) return { error: "Connection not found." };
  if (conn.status === "revoked") return { error: `${PROVIDER_LABELS[conn.provider]} removed climbOS's access. Disconnect it and connect again.` };
  const provider = conn.provider;

  if (workerEnabled()) {
    // enqueue_job also limits each workspace to 200 background jobs an hour.
    const { data: requestId, error } = await supabase.rpc("enqueue_job", { ws: ws.id, kind: "commerce_sync", payload: { connection_id: conn.id } });
    if (error || !requestId) {
      if (error) console.error("[money] enqueue_job failed", error.code ?? "", error.message);
      return { error: userMessage(error, "We couldn't start the sync. Try again.") };
    }
    return { ok: `Syncing ${PROVIDER_LABELS[provider]} in the background.`, requestId: String(requestId) };
  }

  const result = await syncStore({
    provider,
    settings: (conn.settings ?? {}) as CommerceSettings,
    apps: commerceApps(),
    port: commerceStorePort(supabase, ws, { ...conn, provider }),
  });
  refresh();
  if (!result.ok) {
    console.error(`[money] ${provider} sync failed`, result.error instanceof Error ? result.error.message : result.error);
    return { error: result.message };
  }
  return { ok: syncDoneMessage(result) };
}

/** Removes a commerce connection and its sealed key. Numbers already synced stay. */
export async function disconnectCommerce(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(text(fd, "slug"));
  if (!ws || ws.role === "viewer") return { error: "Only people on the team can disconnect services." };
  const supabase = await createClient();
  const { data: conn } = await supabase.from("connections").select("id, provider").eq("id", text(fd, "id")).eq("workspace_id", ws.id).maybeSingle();
  if (!conn || !isCommerceProvider(conn.provider)) return { error: "Connection not found." };
  const { error } = await supabase.from("connections").delete().eq("id", conn.id);
  if (error) {
    console.error("[money] disconnect failed", error.message);
    return { error: "We couldn't disconnect it. Please try again." };
  }
  refresh();
  return { ok: "Disconnected." };
}
