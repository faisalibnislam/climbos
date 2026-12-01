"use server";

// Settings › Business profile, version 2 (packages/leads/src/business-profile/): the
// structured fields (each saves itself), the AI suggestions (Accept, Edit,
// Dismiss, Accept all, Suggest again) and the re-rank that follows a change.
// Everything goes through save_business_profile() (one transaction for the
// fields and the decisions) under the person's own client; the desktop twin
// runs these as they are (business-profile-actions.desktop.ts).

import { refresh } from "next/cache";
import { cleanTitle } from "@climbos/leads/clean";
import {
  acceptAll,
  applyDecision,
  cleanField,
  cleanProfile,
  isProfileField,
  type OfferSuggestion,
  type ProfileField,
  type ProfileSuggestion,
} from "@climbos/leads/business-profile";
import type { SaveResult } from "@/lib/autosave";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

const NOT_ALLOWED = "Only people who can edit this workspace can change its business profile.";

async function editable(slug: string) {
  const ws = await workspaceBySlug(String(slug).slice(0, 60));
  if (!ws) return { error: "Workspace not found." } as const;
  if (ws.role === "viewer") return { error: NOT_ALLOWED } as const;
  return { ws, supabase: await createClient() } as const;
}

/** A field's value from the editor: text, comma or line separated lists, titles (seniority and department read from each), or JSON. */
async function parseFieldInput(field: ProfileField, raw: unknown): Promise<unknown> {
  if (field === "icp.roles") {
    const titles = typeof raw === "string" ? raw.split(/\r?\n|[,;]/) : Array.isArray(raw) ? raw : [];
    return cleanField(
      field,
      titles.map((t) => {
        if (typeof t !== "string") return t;
        const c = cleanTitle(t);
        return { title: t.trim(), seniority: c.seniority, department: c.department };
      }),
    );
  }
  if (typeof raw === "string" && (field === "triggers" || raw.trim().startsWith("["))) {
    try {
      return cleanField(field, JSON.parse(raw));
    } catch {
      return cleanField(field, raw);
    }
  }
  return cleanField(field, raw);
}

/** Autosave of one profile field. */
export async function saveProfileField(slug: string, field: string, raw: string | string[]): Promise<SaveResult> {
  if (!isProfileField(field)) return { error: "That isn't a profile field." };
  const r = await editable(slug);
  if ("error" in r) return { error: r.error! };
  const value = await parseFieldInput(field, raw);
  const { error } = await r.supabase.rpc("save_business_profile", { ws: r.ws.id, fields: { [field]: value } });
  if (error) return { error: error.code === "42501" ? NOT_ALLOWED : "Couldn't save" };
  return { ok: true };
}

type Row = { id: string; field: string; value: unknown; status: string };

async function profileOf(supabase: Awaited<ReturnType<typeof createClient>>, ws: string) {
  const { data } = await supabase.from("business_profiles").select("profile, profile_edited").eq("workspace_id", ws).maybeSingle();
  return { profile: cleanProfile(data?.profile ?? {}), edited: new Set<string>((data?.profile_edited as string[] | null) ?? []) };
}

async function addOffer(supabase: Awaited<ReturnType<typeof createClient>>, ws: string, o: OfferSuggestion): Promise<boolean> {
  const name = o.name.trim().slice(0, 80);
  if (!name) return false;
  const { count } = await supabase.from("workspace_offers").select("id", { count: "exact", head: true }).eq("workspace_id", ws);
  const { error } = await supabase
    .from("workspace_offers")
    .insert({ workspace_id: ws, name, problems: (o.problems ?? []).slice(0, 10), price_band: o.priceBand?.slice(0, 60) ?? null, position: count ?? 0, origin: "profile" });
  return !error;
}

/** Accept, edit or dismiss one suggestion. Accepting a list item adds it; a text replaces the text; an offer becomes an offer. */
export async function decideSuggestion(slug: string, id: string, action: "accept" | "edit" | "dismiss", edited?: string): Promise<SaveResult> {
  if (!["accept", "edit", "dismiss"].includes(action)) return { error: "Choose accept, edit or dismiss." };
  const r = await editable(slug);
  if ("error" in r) return { error: r.error! };
  const { data } = await r.supabase.from("business_profile_suggestions").select("id, field, value, status").eq("id", id).eq("workspace_id", r.ws.id).maybeSingle();
  const s = data as Row | null;
  if (!s || s.status !== "pending") return { error: "That suggestion was already handled." };
  let fields: Record<string, unknown> = {};
  let final: unknown = null;
  if (action !== "dismiss") {
    if (s.field === "offers") {
      const offer = { ...(s.value as OfferSuggestion), ...(action === "edit" && edited?.trim() ? { name: edited.trim() } : {}) };
      if (!(await addOffer(r.supabase, r.ws.id, offer))) return { error: "Couldn't add the offer." };
      final = offer;
    } else if (isProfileField(s.field)) {
      const { profile } = await profileOf(r.supabase, r.ws.id);
      const value = action === "edit" ? await parseFieldInput(s.field, edited ?? "") : s.value;
      const next = applyDecision(profile, { field: s.field, value: s.value }, action === "edit" ? { action: "edit", value } : { action: "accept" });
      if (next.field) fields = { [next.field]: valueAt(next.profile, next.field) };
      final = value;
    }
  }
  const status = action === "accept" ? "accepted" : action === "edit" ? "edited" : "dismissed";
  const { error } = await r.supabase.rpc("save_business_profile", { ws: r.ws.id, fields, decisions: [{ id, status, final_value: final }] });
  if (error) return { error: "Couldn't save" };
  refresh();
  return { ok: true };
}

const valueAt = (p: object, field: string) => field.split(".").reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], p);

/** "Accept all": adds every pending list item and offer; a text the person edited is left for its own Accept. */
export async function acceptAllSuggestions(slug: string): Promise<{ ok: true; applied: number; skipped: number } | { error: string }> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error! };
  const { data } = await r.supabase.from("business_profile_suggestions").select("id, field, value, status").eq("workspace_id", r.ws.id).eq("status", "pending").order("confidence", { ascending: false }).limit(200);
  const pending = ((data ?? []) as Row[]).filter((s) => s.field === "offers" || isProfileField(s.field)) as (Row & Pick<ProfileSuggestion, "field">)[];
  if (!pending.length) return { ok: true, applied: 0, skipped: 0 };
  const { profile, edited } = await profileOf(r.supabase, r.ws.id);
  const res = acceptAll(profile, pending, edited);
  let offers = 0;
  for (const s of pending.filter((x) => x.field === "offers")) if (await addOffer(r.supabase, r.ws.id, s.value as OfferSuggestion)) offers += 1;
  const applied = new Set([...res.applied, ...pending.filter((x) => x.field === "offers").map((x) => x.id)]);
  const fields = Object.fromEntries(res.fields.map((f) => [f, valueAt(res.profile, f)]));
  const decisions = pending.filter((s) => applied.has(s.id)).map((s) => ({ id: s.id, status: "accepted", final_value: s.value }));
  const { error } = await r.supabase.rpc("save_business_profile", { ws: r.ws.id, fields, decisions });
  if (error) return { error: "Couldn't save" };
  refresh();
  return { ok: true, applied: applied.size, skipped: pending.length - applied.size };
}

/** "Suggest again": reads the website (and pasted text) in the background; returns the job to follow. */
export async function requestProfileSuggestions(slug: string, pasted: string): Promise<{ requestId: string } | { error: string }> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error! };
  const { data, error } = await r.supabase.rpc("enqueue_job", { ws: r.ws.id, kind: "profile_suggest", payload: { pasted: String(pasted ?? "").slice(0, 7_000) } });
  if (error || !data) return { error: error?.message?.includes("Too many") ? "Too many background jobs this hour. Try again later." : "Couldn't start reading your website." };
  return { requestId: String(data) };
}

/** The re-rank waiting or running after the latest change, to follow its progress (null when there is none). */
export async function latestProfileRerank(slug: string): Promise<string | null> {
  const ws = await workspaceBySlug(String(slug).slice(0, 60));
  if (!ws) return null;
  const { data } = await (await createClient())
    .from("job_requests")
    .select("id")
    .eq("workspace_id", ws.id)
    .eq("kind", "profile_rerank")
    .in("status", ["queued", "running"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data?.id as string | undefined) ?? null;
}
