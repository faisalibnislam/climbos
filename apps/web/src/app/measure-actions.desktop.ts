// Desktop twin of measure-actions.ts (docs/stage4-conversion.md, "Actions").
// Choosing the Search Console site and Analytics property is a checked RPC
// under row-level security and runs as is. A sync is a job request: the
// engine's google_sync (apps/mac/src-tauri/src/tasks/google_sync) opens the
// sealed token and pulls Search Console and GA4 by date, and the page follows
// its progress. A disconnect removes the connection and, when asked, the
// synced numbers (the engine's /__climbos/engage/forget-google: those tables
// need the service role).
import { refresh } from "next/cache";
import { EngineError, engineApi } from "@/desktop/data/engine";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { userMessage } from "@/lib/db-errors";
import type { FormState } from "./actions";
import type { GoogleSyncState } from "./measure-actions";

export const DESKTOP_AS_IS = ["chooseSources"] as const;

export async function disconnectGoogle(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role === "viewer") return { error: "Only people on the team can disconnect Google." };
  const id = String(fd.get("id") ?? "");
  const supabase = await createClient();
  const { data: conn } = await supabase.from("connections").select("id").eq("id", id).eq("workspace_id", ws.id).eq("provider", "google").maybeSingle();
  if (!conn) return { error: "Connection not found." };
  const { error } = await supabase.from("connections").delete().eq("id", id);
  if (error) return { error: "We couldn't remove the connection. Please try again." };
  if (fd.get("delete_data") === "on") {
    try {
      await engineApi("/__climbos/engage/forget-google", { workspaceId: ws.id });
    } catch (e) {
      refresh();
      return { ok: `Google is disconnected. Synced numbers were kept: ${e instanceof EngineError ? e.message : "climbOS couldn't remove them just now."}` };
    }
  }
  refresh();
  return { ok: "Google is disconnected. To stop climbOS's access at Google too, remove it in your Google account's third-party access." };
}

export async function syncGoogle(_: GoogleSyncState, fd: FormData): Promise<GoogleSyncState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role === "viewer") return { error: "Only people on the team can sync." };
  const supabase = await createClient();
  const { data: conn } = await supabase.from("connections").select("id, settings, status").eq("id", String(fd.get("id") ?? "")).eq("workspace_id", ws.id).eq("provider", "google").maybeSingle();
  if (!conn) return { error: "Connection not found." };
  const settings = (conn.settings ?? {}) as { searchConsoleSite?: string | null; analyticsProperty?: string | null };
  if (!settings.searchConsoleSite && !settings.analyticsProperty) return { error: "Choose a website or an Analytics property first." };
  // enqueue_job also limits each workspace to 200 background jobs an hour.
  const { data: requestId, error } = await supabase.rpc("enqueue_job", { ws: ws.id, kind: "google_sync", payload: { connection_id: conn.id } });
  if (error || !requestId) return { error: userMessage(error, "We couldn't start the sync. Try again.") };
  return { ok: "Syncing Google in the background.", requestId: String(requestId) };
}
