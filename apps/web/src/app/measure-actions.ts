"use server";

import { refresh } from "next/cache";
import { accessToken, analyticsFacts, searchConsoleFacts } from "@/lib/google";
import { open } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

const iso = (d: Date) => d.toISOString().slice(0, 10);

export async function chooseSources(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role === "viewer") return { error: "Only owners and editors can change connections." };
  const supabase = await createClient();
  const { error } = await supabase
    .from("connections")
    .update({
      settings: {
        ...(JSON.parse(String(fd.get("settings") ?? "{}")) as object),
        searchConsoleSite: String(fd.get("site") ?? "") || null,
        analyticsProperty: String(fd.get("property") ?? "") || null,
      },
      updated_at: new Date().toISOString(),
    })
    .eq("id", String(fd.get("id") ?? ""));
  if (error) return { error: "We couldn't save your choice." };
  refresh();
  return { ok: "Saved" };
}

/**
 * Disconnects Google: revokes the token at Google, deletes the stored
 * connection and, if asked, the numbers synced from it. Google's OAuth
 * review expects this to exist in the app.
 */
export async function disconnectGoogle(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role === "viewer") return { error: "Only owners and editors can disconnect Google." };
  const id = String(fd.get("id") ?? "");
  const supabase = await createClient();
  const { data: conn } = await supabase.from("connections").select("id").eq("id", id).eq("workspace_id", ws.id).eq("provider", "google").maybeSingle();
  if (!conn) return { error: "Connection not found." };

  // Revoke first so the token stops working even if the delete below fails.
  try {
    const { data: sealed } = await supabase.rpc("connection_secret", { conn: id });
    if (sealed) {
      await fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: open(String(sealed)) }),
        signal: AbortSignal.timeout(10_000),
      });
    }
  } catch (e) {
    console.error("google revoke failed", e instanceof Error ? e.message : e);
  }

  const { error } = await supabase.from("connections").delete().eq("id", id);
  if (error) return { error: "We couldn't remove the connection. Please try again." };

  if (fd.get("delete_data") === "on") {
    const admin = createAdminClient();
    if (!admin) return { ok: "Google is disconnected. Synced numbers were kept because the server key isn't set." };
    await admin.from("daily_facts").delete().eq("workspace_id", ws.id).eq("source", "google");
  }
  refresh();
  return { ok: "Google is disconnected." };
}

/** Pulls the last 90 days from Search Console and GA4 into daily facts. */
export async function syncGoogle(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role === "viewer") return { error: "Only owners and editors can sync." };
  const id = String(fd.get("id") ?? "");
  const supabase = await createClient();
  const { data: conn } = await supabase.from("connections").select("id, settings").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!conn) return { error: "Connection not found." };
  const settings = conn.settings as { searchConsoleSite?: string | null; analyticsProperty?: string | null };
  if (!settings.searchConsoleSite && !settings.analyticsProperty) return { error: "Choose a Search Console site or an Analytics property first." };

  try {
    const { data: sealed } = await supabase.rpc("connection_secret", { conn: id });
    const token = await accessToken(open(String(sealed)));
    const to = new Date(Date.now() - 2 * 86_400_000);
    const from = new Date(to.getTime() - 89 * 86_400_000);
    const facts = [
      ...(settings.searchConsoleSite ? await searchConsoleFacts(token, settings.searchConsoleSite, iso(from), iso(to)) : []),
      ...(settings.analyticsProperty ? await analyticsFacts(token, settings.analyticsProperty, iso(from), iso(to)) : []),
    ];
    const { data: n, error } = await supabase.rpc("upsert_facts", { conn: id, facts });
    if (error) throw new Error(error.message);
    refresh();
    return { ok: `Synced ${n} daily numbers.` };
  } catch (e) {
    await supabase.from("connections").update({ status: "error", last_error: e instanceof Error ? e.message.slice(0, 300) : "Sync failed" }).eq("id", id);
    refresh();
    return { error: "Sync failed. Try reconnecting Google." };
  }
}
