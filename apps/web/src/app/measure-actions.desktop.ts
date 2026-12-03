// Desktop twin of measure-actions.ts (docs/stage4-conversion.md, "Actions").
// Choosing the Search Console site and Analytics property is a checked RPC
// under row-level security and runs as is. Syncing and revoking need the
// Google client secret and the key the token was sealed with, which only the
// web server has until Google sign-in comes to the Mac app (the OAuth
// connections work in the engine), so here a sync says so plainly, and a
// disconnect removes the connection and, when asked, the synced numbers
// (the engine's /__climbos/engage/forget-google: daily_facts needs the
// service role).
import { refresh } from "next/cache";
import { EngineError, engineApi } from "@/desktop/data/engine";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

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

export async function syncGoogle(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role === "viewer") return { error: "Only people on the team can sync." };
  return { error: "Syncing Google from the Mac app comes with Google sign-in in the app. Your numbers so far stay here." };
}
