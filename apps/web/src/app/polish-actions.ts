"use server";

import { refresh } from "next/cache";
import { analyseOne } from "@climbos/insights";
import { contactsToCreate, feedbackRows, listForms, listResponses, livoformConfigured, refreshTokens, type LivoformResponse } from "@/lib/livoform";
import { open, seal } from "@/lib/secrets";
import { normaliseDomain, normaliseLocalPart, resendDomains } from "@/lib/sending-domains";
import { createAdminClient } from "@/lib/supabase/admin";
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
  if (!livoformConfigured()) return { error: "Livoform isn't set up on this server yet." };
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

// ---------------------------------------------------------------------------
// Own sending domain
// ---------------------------------------------------------------------------

function resend() {
  const key = process.env.RESEND_API_KEY?.trim();
  return key ? resendDomains(key) : null;
}

export async function addSendingDomain(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can add a sending domain." };
  const domain = normaliseDomain(text(fd, "domain", 260));
  if (!domain) return { error: "Enter a domain like yourbusiness.com." };
  if (/(^|\.)climbos\.app$/.test(domain)) return { error: "Use your own business's domain." };
  const local = normaliseLocalPart(text(fd, "from_local", 64) || "hello");
  if (!local) return { error: "The address before the @ can use letters, numbers, dots, dashes and underscores." };

  const supabase = await createClient();
  const { data: row, error } = await supabase.from("sending_domains").insert({ workspace_id: ws.id, domain, from_local: local }).select("id").single();
  if (error) {
    return { error: error.code === "23505" ? "That domain is already added." : "We couldn't add that domain. Try again." };
  }

  const api = resend();
  if (!api) {
    refresh();
    return { ok: `Added ${domain}. Email sending isn't switched on for this server yet, so the DNS records below are an outline of what you'll add.` };
  }
  const admin = createAdminClient();
  if (!admin) {
    refresh();
    return { error: "Added, but the server can't record the provider's answer (SUPABASE_SECRET_KEY is missing)." };
  }
  try {
    const d = await api.create(domain);
    await admin.from("sending_domains").update({ provider_id: d.id, status: d.status, records: d.records, last_checked_at: new Date().toISOString() }).eq("id", row.id);
  } catch (e) {
    console.error("[sending-domain] create failed", e instanceof Error ? e.message : e);
    refresh();
    return { error: "Added here, but Resend didn't accept it. Check the domain, remove it and try again." };
  }
  refresh();
  return { ok: `Added ${domain}. Add the DNS records below, then check again.` };
}

export async function checkSendingDomain(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can check a sending domain." };
  const supabase = await createClient();
  const { data: d } = await supabase.from("sending_domains").select("id, domain, provider_id, status").eq("workspace_id", ws.id).eq("id", text(fd, "id", 40)).maybeSingle();
  if (!d) return { error: "That domain isn't in this workspace." };
  const api = resend();
  const admin = createAdminClient();
  if (!api || !admin) return { error: "Checking needs email sending switched on for this server (RESEND_API_KEY)." };
  try {
    let id = d.provider_id as string | null;
    if (!id) id = (await api.create(d.domain)).id;
    else await api.verify(id);
    const now = new Date().toISOString();
    const fresh = await api.get(id);
    await admin
      .from("sending_domains")
      .update({
        provider_id: id,
        status: fresh.status,
        records: fresh.records,
        last_checked_at: now,
        verified_at: fresh.status === "verified" ? now : null,
      })
      .eq("id", d.id);
    refresh();
    return fresh.status === "verified"
      ? { ok: `${d.domain} is verified. Journeys now send from it.` }
      : { ok: "Not verified yet. DNS changes can take up to a few hours; check again later." };
  } catch (e) {
    console.error("[sending-domain] check failed", e instanceof Error ? e.message : e);
    return { error: "We couldn't check with Resend. Try again in a minute." };
  }
}

export async function removeSendingDomain(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(fd);
  if (!ws) return { error: "Only owners and editors can remove a sending domain." };
  const supabase = await createClient();
  const { data: d } = await supabase
    .from("sending_domains")
    .delete()
    .eq("workspace_id", ws.id)
    .eq("id", text(fd, "id", 40))
    .select("domain, provider_id")
    .maybeSingle();
  if (!d) return { error: "That domain isn't in this workspace." };
  const api = resend();
  if (api && d.provider_id) await api.remove(d.provider_id).catch((e) => console.error("[sending-domain] remove failed", e instanceof Error ? e.message : e));
  refresh();
  return { ok: `Removed ${d.domain}. Journeys send from the shared climbOS domain again.` };
}
