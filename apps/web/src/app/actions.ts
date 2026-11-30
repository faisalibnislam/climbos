"use server";

import { createHash, randomBytes } from "node:crypto";
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { appOrigin } from "@/lib/app-url";
import { expireLandingPages } from "@/lib/landing-cache";
import { createClient, currentUser } from "@/lib/supabase/server";
import { isMissingColumn, MAX_BRAND_COLORS, normaliseColor, validTimeZone } from "@/lib/business-profile";
import { pathWorkspace } from "@/lib/content-media";
import { slugify, workspaceBySlug } from "@/lib/workspaces";
import type { SaveResult } from "@/lib/autosave";
import { withValues, type FormValues } from "@/lib/form-values";
import { userMessage } from "@/lib/db-errors";

/**
 * What a form action returns. `values` echoes what was typed when the action
 * fails (lib/form-values `withValues`), so a form submitted without
 * JavaScript can fill itself in again.
 */
export type FormState = { error?: string; ok?: string; link?: string; values?: FormValues } | undefined;

const MODELS = new Set(["ecommerce", "local_services", "agency", "saas", "b2b", "other"]);

function text(fd: FormData, key: string, max = 500): string {
  return String(fd.get(key) ?? "").trim().slice(0, max);
}

function normaliseUrl(raw: string): string | null {
  if (!raw) return null;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const u = new URL(withScheme);
    return u.hostname.includes(".") ? u.toString().replace(/\/$/, "") : null;
  } catch {
    return null;
  }
}

/** Sender defaults from a form: name, postal address and time zone. */
function senderFields(fd: FormData): { error: string } | { sender_name: string | null; postal_address: string | null; time_zone: string | null } {
  const senderName = text(fd, "sender_name", 120);
  const postal = text(fd, "postal_address", 500);
  const tz = text(fd, "time_zone", 64);
  if (postal && postal.length < 5) return { error: "Enter the full postal address, as it should appear in email footers." };
  if (tz && !validTimeZone(tz)) return { error: "Choose your time zone from the list." };
  return { sender_name: senderName || null, postal_address: postal || null, time_zone: tz || null };
}

export async function createWorkspace(_: FormState, fd: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user) redirect("/sign-in?next=/onboarding");

  const name = text(fd, "name", 80);
  const rawUrl = text(fd, "website", 300);
  const model = text(fd, "business_model", 40);
  const goal = text(fd, "goal", 300);
  if (!name) return withValues(fd, { error: "Give your workspace a name, usually your business name." });
  const website = normaliseUrl(rawUrl);
  if (rawUrl && !website) return withValues(fd, { error: "That website address doesn't look right. Try something like acme.com." });
  const sender = senderFields(fd);
  if ("error" in sender) return withValues(fd, sender);

  const supabase = await createClient();
  let slug = slugify(name);
  let workspaceId: string | null = null;
  for (let attempt = 0; attempt < 4 && !workspaceId; attempt++) {
    const { data, error } = await supabase.rpc("create_workspace", { ws_name: name, ws_slug: slug });
    if (!error) workspaceId = data as string;
    else if (error.code === "23505") slug = `${slugify(name).slice(0, 34)}-${randomBytes(2).toString("hex")}`;
    else return withValues(fd, { error: "We couldn't create the workspace. Please try again." });
  }
  if (!workspaceId) return withValues(fd, { error: "We couldn't find a free web address for this workspace. Try a different name." });

  const base = {
    website_url: website,
    business_model: MODELS.has(model) ? model : null,
    goal: goal || null,
    updated_by: user.id,
    updated_at: new Date().toISOString(),
  };
  const { error: profileError } = await supabase
    .from("business_profiles")
    .update({ ...base, ...sender })
    .eq("workspace_id", workspaceId);
  // A database without the sender columns yet still gets the rest.
  if (isMissingColumn(profileError)) await supabase.from("business_profiles").update(base).eq("workspace_id", workspaceId);

  redirect(`/app/${slug}`);
}

export type BusinessField =
  | "business_name"
  | "website"
  | "business_model"
  | "offerings"
  | "customers"
  | "locations"
  | "channels"
  | "goal"
  | "sender_name"
  | "postal_address"
  | "time_zone"
  | "logo_path"
  | "brand_colors";

// What live landing pages and email footers show.
const SHOWN_ON_PAGES = new Set<BusinessField>(["business_name", "sender_name", "postal_address", "logo_path", "brand_colors"]);

/**
 * Saves one business profile field (Settings › Business profile saves as you
 * type). Only that column is written, so two people editing different fields
 * don't overwrite each other.
 */
export async function saveBusinessField(slug: string, field: BusinessField, value: string | string[]): Promise<SaveResult> {
  const ws = await workspaceBySlug(String(slug).slice(0, 60));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Viewers can't change the business profile." };
  const str = (max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
  const list = () =>
    str(600)
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 20);
  const supabase = await createClient();

  if (field === "business_name") {
    if (ws.role !== "owner") return { error: "Only the workspace owner can change the name." };
    const name = str(80);
    if (!name) return { error: "Give your business a name." };
    const { error } = await supabase.from("workspaces").update({ name }).eq("id", ws.id);
    if (error) return { error: "Couldn't save" };
    expireLandingPages(ws.slug);
    refresh();
    return { ok: true };
  }

  let column: Record<string, unknown>;
  switch (field) {
    case "website": {
      const raw = str(300);
      const website = normaliseUrl(raw);
      if (raw && !website) return { error: "That website address doesn't look right. Try something like acme.com." };
      column = { website_url: website };
      break;
    }
    case "business_model": {
      const model = str(40);
      column = { business_model: MODELS.has(model) ? model : null };
      break;
    }
    case "offerings":
    case "customers":
      column = { [field]: str(1000) || null };
      break;
    case "locations":
    case "channels":
      column = { [field]: list() };
      break;
    case "goal":
      column = { goal: str(300) || null };
      break;
    case "sender_name":
      column = { sender_name: str(120) || null };
      break;
    case "postal_address": {
      const postal = str(500);
      if (postal && postal.length < 5) return { error: "Enter the full postal address, as it should appear in email footers." };
      column = { postal_address: postal || null };
      break;
    }
    case "time_zone": {
      const tz = str(64);
      if (tz && !validTimeZone(tz)) return { error: "Choose your time zone from the list." };
      column = { time_zone: tz || null };
      break;
    }
    case "logo_path": {
      const logo = str(260);
      if (logo && pathWorkspace(logo) !== ws.id.toLowerCase()) return { error: "That logo didn't upload properly. Please upload it again." };
      column = { logo_path: logo || null };
      break;
    }
    case "brand_colors": {
      const colors: string[] = [];
      for (const raw of Array.isArray(value) ? value : []) {
        const c = normaliseColor(String(raw));
        if (c && !colors.includes(c)) colors.push(c);
      }
      column = { brand_colors: colors.slice(0, MAX_BRAND_COLORS) };
      break;
    }
    default:
      return { error: "Unknown field." };
  }
  const { error } = await supabase
    .from("business_profiles")
    .update({ ...column, updated_at: new Date().toISOString() })
    .eq("workspace_id", ws.id);
  if (error) return { error: isMissingColumn(error) ? "This setting isn't available yet." : "Couldn't save" };
  if (SHOWN_ON_PAGES.has(field)) expireLandingPages(ws.slug);
  // The logo shows in the workspace switcher.
  if (field === "logo_path") refresh();
  return { ok: true };
}

/** Just the sender details, from the prompt shown before the first email goes out. */
export async function saveSenderDetails(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(text(fd, "slug", 60));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Ask an owner or editor to add these details." };
  const sender = senderFields(fd);
  if ("error" in sender) return sender;
  if (!sender.postal_address) return { error: "Add your postal address. Every marketing email has to show one." };
  const supabase = await createClient();
  const { error } = await supabase
    .from("business_profiles")
    .update({ ...sender, updated_at: new Date().toISOString() })
    .eq("workspace_id", ws.id);
  if (error) return { error: "We couldn't save these details. Please try again." };
  // Landing page footers show the sender name and postal address.
  expireLandingPages(ws.slug);
  refresh();
  return { ok: "Saved. Your emails will use these details." };
}

/**
 * Approve or reject one approval (owners and editors; decide_approval checks
 * the role). Returns the error in plain words, so the approval card can roll
 * its optimistic state back and say why.
 */
export async function decideApproval(_: FormState, fd: FormData): Promise<FormState> {
  const id = text(fd, "id", 60);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { error: "That approval doesn't exist any more." };
  const approve = text(fd, "decision", 10) === "approve";
  const supabase = await createClient();
  const [{ error }, { data: approval }] = await Promise.all([
    supabase.rpc("decide_approval", { approval_id: id, approve, note: text(fd, "note", 500) || null }),
    supabase.from("approvals").select("kind, workspaces(slug)").eq("id", id).maybeSingle(),
  ]);
  if (error) return { error: userMessage(error, approve ? "We couldn't approve this. Try again." : "We couldn't reject this. Try again.") };
  // An approved page version goes live now, so the cached public page expires.
  const wsSlug = (approval?.workspaces as { slug?: string } | null)?.slug;
  if (approve && approval?.kind === "page.publish" && wsSlug) expireLandingPages(wsSlug);
  refresh();
  return { ok: approve ? "Approved." : "Rejected." };
}

export async function inviteMember(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(text(fd, "slug", 60));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role !== "owner") return { error: "Only owners can invite people." };
  const email = text(fd, "email", 200).toLowerCase();
  const role = text(fd, "role", 10) === "viewer" ? "viewer" : "editor";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter a valid email address." };

  const token = randomBytes(24).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const supabase = await createClient();
  const { error } = await supabase.rpc("create_invite", {
    ws: ws.id,
    invite_email: email,
    invite_role: role,
    token_hash_in: tokenHash,
  });
  if (error) return { error: "We couldn't create the invite. Please try again." };

  // From APP_URL, not the Host header, so a forged Host can't put another site in the link.
  const origin = appOrigin();
  refresh();
  return {
    ok: `Invite ready for ${email}. Copy the link and send it to them. It works once and expires in 7 days.`,
    link: `${origin}/invite/${token}`,
  };
}
