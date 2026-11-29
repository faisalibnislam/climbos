"use server";

import { refresh } from "next/cache";
import { analyseOne } from "@climbos/insights";
import { contactsToCreate, feedbackRows, listForms, listResponses, livoformConfigured, refreshTokens, type LivoformResponse } from "@/lib/livoform";
import { open, seal } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

const text = (fd: FormData, k: string, max = 300) => String(fd.get(k) ?? "").trim().slice(0, max);

async function editable(fd: FormData) {
  const ws = await workspaceBySlug(text(fd, "slug"));
  return ws && ws.role !== "viewer" ? ws : null;
}

// ---------------------------------------------------------------------------
// Livoform
// ---------------------------------------------------------------------------

type Sealed = { refresh: string | null; access: string; expiresAt: number | null };
const MAX_RESPONSES = 2_000;

/** Pulls new Livoform responses into contacts (with the consent given) and feedback. */
export async function importLivoform(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can import responses." };
  if (!livoformConfigured()) return { error: "Importing from Livoform is coming soon." };
  const supabase = await createClient();
  const { data: conn } = await supabase
    .from("connections")
    .select("id, external_id, account_label, scopes, settings")
    .eq("workspace_id", ws.id)
    .eq("provider", "livoform")
    .maybeSingle();
  if (!conn) return { error: "Connect Livoform first." };

  let responses: LivoformResponse[] = [];
  const since = typeof conn.settings?.lastImportAt === "string" ? conn.settings.lastImportAt : null;
  try {
    const { data: sealed, error } = await supabase.rpc("connection_secret", { conn: conn.id });
    if (error || !sealed) throw new Error("secret");
    const tokens = JSON.parse(open(sealed as string)) as Sealed;
    let access = tokens.access;
    if (tokens.refresh && (!tokens.expiresAt || tokens.expiresAt < Date.now() + 60_000)) {
      const t = await refreshTokens(tokens.refresh);
      access = t.access_token;
      // Keep the newest refresh token if Livoform rotates it.
      await supabase.rpc("save_connection", {
        ws: ws.id,
        provider_in: "livoform",
        external_id_in: conn.external_id,
        label: conn.account_label,
        scopes_in: conn.scopes,
        secret: seal(JSON.stringify({ refresh: t.refresh_token ?? tokens.refresh, access, expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : null })),
        settings_in: {},
      });
    }
    for (const form of await listForms(access)) {
      if (responses.length >= MAX_RESPONSES) break;
      responses = responses.concat(await listResponses(access, form.id, since, MAX_RESPONSES - responses.length));
    }
  } catch (e) {
    console.error("[livoform] import failed", e instanceof Error ? e.message : e);
    return { error: "We couldn't reach Livoform. Try again, or reconnect it." };
  }
  if (!responses.length) {
    await markImported(supabase, conn.id, conn.settings, new Date().toISOString());
    refresh();
    return { ok: "No new responses since the last import." };
  }

  // Contacts: find the ones we already have by email, add the rest.
  const emails = [...new Set(responses.flatMap((r) => (r.email ? [r.email] : [])))];
  const known = new Map<string, string>();
  for (let i = 0; i < emails.length; i += 200) {
    const { data } = await supabase.from("contacts").select("id, email").eq("workspace_id", ws.id).in("email", emails.slice(i, i + 200));
    for (const c of data ?? []) if (c.email) known.set(String(c.email).toLowerCase(), c.id);
  }
  const fresh = contactsToCreate(responses, new Set(known.keys()));
  let added = 0;
  if (fresh.length) {
    const { data, error } = await supabase
      .from("contacts")
      .insert(fresh.map((c) => ({ ...c, workspace_id: ws.id })))
      .select("id, email");
    if (error) console.error("[livoform] contacts insert failed", error.message);
    for (const c of data ?? []) if (c.email) known.set(String(c.email).toLowerCase(), c.id);
    added = data?.length ?? 0;
  }

  const rows = feedbackRows(responses, known).map((r) => {
    const a = analyseOne({ text: r.text, rating: r.rating });
    return { ...r, sentiment: a.sentiment, themes: a.keyphrases };
  });
  let feedback = 0;
  for (let i = 0; i < rows.length; i += 1000) {
    const { data, error } = await supabase.rpc("import_feedback", { ws: ws.id, rows: rows.slice(i, i + 1000) });
    if (error) {
      console.error("[livoform] feedback import failed", error.message);
      refresh();
      return { error: "Contacts were added, but the answers couldn't be saved. Try again." };
    }
    feedback += Number(data ?? 0);
  }
  const newest = responses.reduce((m, r) => (r.submittedAt > m ? r.submittedAt : m), since ?? "");
  await markImported(supabase, conn.id, conn.settings, newest || new Date().toISOString());
  refresh();
  return { ok: `Imported ${responses.length} responses: ${added} new contacts, ${feedback} pieces of feedback.` };
}

async function markImported(supabase: Awaited<ReturnType<typeof createClient>>, id: string, settings: Record<string, unknown> | null, at: string) {
  await supabase
    .from("connections")
    .update({ settings: { ...(settings ?? {}), lastImportAt: at, lastImportRunAt: new Date().toISOString() }, updated_at: new Date().toISOString() })
    .eq("id", id);
}

export async function disconnectLivoform(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can disconnect Livoform." };
  const supabase = await createClient();
  const { error } = await supabase.from("connections").delete().eq("workspace_id", ws.id).eq("provider", "livoform");
  if (error) return { error: "We couldn't disconnect Livoform. Try again." };
  refresh();
  return { ok: "Livoform disconnected. Contacts and feedback already imported stay." };
}
