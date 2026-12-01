// Desktop twin of money-actions.ts (docs/stage4-conversion.md, "Actions").
// A store sync reads the store's API with sealed keys, so it always goes to
// the job queue here (commerce_sync, which the engine's worker runs as the
// person who asked); the server could also run it inline. Disconnecting is a
// plain delete under row-level security and runs as is.
import { userMessage } from "@/lib/db-errors";
import { isCommerceProvider, PROVIDER_LABELS } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { SyncState } from "./money-actions";

export const DESKTOP_AS_IS = ["disconnectCommerce"] as const;

const text = (fd: FormData, k: string, max = 400) => String(fd.get(k) ?? "").trim().slice(0, max);

export async function syncCommerce(_: SyncState, fd: FormData): Promise<SyncState> {
  const ws = await workspaceBySlug(text(fd, "slug"));
  if (!ws || ws.role === "viewer") return { error: "Only owners and editors can sync." };
  const supabase = await createClient();
  const { data: conn } = await supabase.from("connections").select("id, provider, status").eq("id", text(fd, "id")).eq("workspace_id", ws.id).maybeSingle();
  if (!conn || !isCommerceProvider(conn.provider)) return { error: "Connection not found." };
  if (conn.status === "revoked") return { error: `${PROVIDER_LABELS[conn.provider]} removed climbOS's access. Disconnect it and connect again.` };
  // enqueue_job also limits each workspace to 200 background jobs an hour.
  const { data: requestId, error } = await supabase.rpc("enqueue_job", { ws: ws.id, kind: "commerce_sync", payload: { connection_id: conn.id } });
  if (error || !requestId) return { error: userMessage(error, "We couldn't start the sync. Try again.") };
  return { ok: `Syncing ${PROVIDER_LABELS[conn.provider]} in the background.`, requestId: String(requestId) };
}
