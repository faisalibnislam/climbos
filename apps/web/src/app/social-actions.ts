"use server";

import { refresh } from "next/cache";
import { networkForProvider } from "@climbos/social";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

// Social connections. Accounts connect through each network's own sign-in
// (see /api/connections/social and /api/connections/bluesky); these actions
// only remove a connection or pick which account posts go to.

async function socialConnection(fd: FormData) {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role === "viewer") return null;
  const id = String(fd.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const supabase = await createClient();
  const { data } = await supabase.from("connections").select("id, provider, settings").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!data || !networkForProvider(data.provider)) return null;
  return { ws, supabase, conn: data as { id: string; provider: string; settings: Record<string, unknown> } };
}

/** Removes a social connection. Posts already sent stay on the network. */
export async function disconnectSocial(fd: FormData): Promise<void> {
  const found = await socialConnection(fd);
  if (!found) return;
  await found.supabase.from("connections").delete().eq("id", found.conn.id).eq("workspace_id", found.ws.id);
  refresh();
}

/** With several accounts on one network, picks the one posts go to. */
export async function makeSocialPrimary(fd: FormData): Promise<void> {
  const found = await socialConnection(fd);
  if (!found) return;
  const { supabase, ws, conn } = found;
  const { data: siblings } = await supabase.from("connections").select("id, settings").eq("workspace_id", ws.id).eq("provider", conn.provider);
  // Each account is a separate row, so the updates go out together rather than one after another.
  await Promise.all(
    (siblings ?? []).map((s) =>
      supabase.rpc("set_connection_settings", { conn: s.id, settings: { ...((s.settings ?? {}) as Record<string, unknown>), primary: s.id === conn.id } }),
    ),
  );
  refresh();
}
