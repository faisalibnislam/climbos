"use server";

import { refresh } from "next/cache";
import { networkForProvider, providerFor, PublishError, verifyBluesky } from "@climbos/social";
import { seal } from "@/lib/secrets";
import { socialFetch } from "@/lib/social";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

// Social connections. Secrets are sealed before they reach the database and
// are never logged or sent back to the browser.

const HANDLE = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i;
const DID = /^did:(plc|web):[a-z0-9._:%-]{3,200}$/i;

/** Connects a Bluesky account with its handle and an app password, after checking them with Bluesky. */
export async function connectBluesky(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role === "viewer") return { error: "Only owners and editors can connect accounts." };
  const identifier = String(fd.get("handle") ?? "").trim().replace(/^@/, "").toLowerCase();
  const appPassword = String(fd.get("app_password") ?? "").trim();
  if (!HANDLE.test(identifier) && !DID.test(identifier)) return { error: "Enter your Bluesky handle, like acme.bsky.social." };
  if (appPassword.length < 8 || appPassword.length > 100) return { error: "Enter an app password from Bluesky (Settings → Privacy and security → App passwords)." };
  if (!process.env.CONNECTIONS_KEY) return { error: "Connections aren't set up on this server yet (CONNECTIONS_KEY is missing)." };

  let account: { did: string; handle: string };
  try {
    account = await verifyBluesky(identifier, appPassword, { fetch: socialFetch });
  } catch (e) {
    return { error: e instanceof PublishError && e.status !== undefined && e.status < 500 ? "Bluesky didn't accept that handle and app password." : "We couldn't reach Bluesky. Try again in a minute." };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_connection", {
    ws: ws.id,
    provider_in: providerFor("bluesky"),
    external_id_in: account.did,
    label: `@${account.handle}`,
    scopes_in: [],
    secret: seal(JSON.stringify({ network: "bluesky", identifier: account.handle, appPassword })),
    settings_in: { network: "bluesky", handle: account.handle },
  });
  if (error) return { error: "We couldn't save the connection." };
  refresh();
  return { ok: `Connected @${account.handle}.` };
}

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
  for (const s of siblings ?? []) {
    const settings = { ...((s.settings ?? {}) as Record<string, unknown>), primary: s.id === conn.id };
    await supabase.from("connections").update({ settings, updated_at: new Date().toISOString() }).eq("id", s.id).eq("workspace_id", ws.id);
  }
  refresh();
}
