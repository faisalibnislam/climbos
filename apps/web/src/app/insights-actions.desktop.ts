// Desktop twin of insights-actions.ts (docs/stage4-conversion.md, "Actions").
// Adding, importing and deleting feedback only use the signed-in person's
// client and run as they are (the analysis is rebuilt in the window shortly
// after, as after() does on the server). Building customer segments reads
// the store's orders with sealed keys, so it always goes to the job queue
// here (commerce_sync with mode "segments", run by the engine's worker).
import { userMessage } from "@/lib/db-errors";
import { isCommerceProvider } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { SegmentsState } from "./insights-actions";

export const DESKTOP_AS_IS = ["addFeedback", "importFeedback", "deleteFeedback"] as const;

const text = (fd: FormData, k: string, max = 400) => String(fd.get(k) ?? "").trim().slice(0, max);

export async function buildSegments(_: SegmentsState, fd: FormData): Promise<SegmentsState> {
  const ws = await workspaceBySlug(text(fd, "slug"));
  if (!ws || ws.role === "viewer") return { error: "Only people on the team can build segments." };
  const supabase = await createClient();
  const { data: conn } = await supabase.from("connections").select("id, provider").eq("id", text(fd, "id", 60)).eq("workspace_id", ws.id).maybeSingle();
  if (!conn || !isCommerceProvider(conn.provider)) return { error: "Store connection not found." };
  // enqueue_job also limits each workspace to 200 background jobs an hour.
  const { data: requestId, error } = await supabase.rpc("enqueue_job", { ws: ws.id, kind: "commerce_sync", payload: { connection_id: conn.id, mode: "segments" } });
  if (error || !requestId) return { error: userMessage(error, "We couldn't start building segments. Try again.") };
  return { ok: "Reading orders in the background.", requestId: String(requestId) };
}
