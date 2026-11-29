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

export type FormState = { error?: string; ok?: string; link?: string } | undefined;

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
  if (!name) return { error: "Give your workspace a name, usually your business name." };
  const website = normaliseUrl(rawUrl);
  if (rawUrl && !website) return { error: "That website address doesn't look right. Try something like acme.com." };
  const sender = senderFields(fd);
  if ("error" in sender) return sender;

  const supabase = await createClient();
  let slug = slugify(name);
  let workspaceId: string | null = null;
  for (let attempt = 0; attempt < 4 && !workspaceId; attempt++) {
    const { data, error } = await supabase.rpc("create_workspace", { ws_name: name, ws_slug: slug });
    if (!error) workspaceId = data as string;
    else if (error.code === "23505") slug = `${slugify(name).slice(0, 34)}-${randomBytes(2).toString("hex")}`;
    else return { error: "We couldn't create the workspace. Please try again." };
  }
  if (!workspaceId) return { error: "We couldn't find a free web address for this workspace. Try a different name." };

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

export async function saveBusinessProfile(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(text(fd, "slug", 60));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Viewers can't change the business profile. Ask an owner or editor." };

  const rawUrl = text(fd, "website", 300);
  const website = normaliseUrl(rawUrl);
  if (rawUrl && !website) return { error: "That website address doesn't look right. Try something like acme.com." };
  const model = text(fd, "business_model", 40);
  const sender = senderFields(fd);
  if ("error" in sender) return sender;
  const list = (key: string) =>
    text(fd, key, 600)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20);

  const supabase = await createClient();
  const base = {
    website_url: website,
    business_model: MODELS.has(model) ? model : null,
    offerings: text(fd, "offerings", 1000) || null,
    customers: text(fd, "customers", 1000) || null,
    locations: list("locations"),
    channels: list("channels"),
    goal: text(fd, "goal", 300) || null,
    updated_at: new Date().toISOString(),
  };
  const brand = brandFields(fd, ws.id);
  if ("error" in brand) return brand;
  // Newest columns first; a database without them yet still saves the rest.
  let error = null as { code?: string } | null;
  for (const row of [{ ...base, ...sender, ...brand }, { ...base, ...sender }, base]) {
    ({ error } = await supabase.from("business_profiles").update(row).eq("workspace_id", ws.id));
    if (!isMissingColumn(error)) break;
  }
  if (error) return { error: "We couldn't save the profile. Please try again." };

  // The business name is the workspace's name, which only owners change.
  const name = text(fd, "business_name", 80);
  if (fd.has("business_name") && ws.role === "owner" && name && name !== ws.name) {
    const { error: nameError } = await supabase.from("workspaces").update({ name }).eq("id", ws.id);
    if (nameError) return { error: "We saved the profile but couldn't change the business name. Please try again." };
  }
  // Live landing pages show the business name, sender name and postal address.
  expireLandingPages(ws.slug);
  refresh();
  return { ok: "Saved" };
}

/** Logo and brand colours from the business profile form. */
function brandFields(fd: FormData, workspaceId: string): { error: string } | { logo_path: string | null; brand_colors: string[] } {
  const logo = text(fd, "logo_path", 260);
  if (logo && pathWorkspace(logo) !== workspaceId.toLowerCase()) return { error: "That logo didn't upload properly. Please upload it again." };
  const colors: string[] = [];
  for (const raw of fd.getAll("brand_colors")) {
    const c = normaliseColor(String(raw));
    if (c && !colors.includes(c)) colors.push(c);
  }
  return { logo_path: logo || null, brand_colors: colors.slice(0, MAX_BRAND_COLORS) };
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

export async function decideApproval(fd: FormData): Promise<void> {
  const supabase = await createClient();
  const id = text(fd, "id", 60);
  const [{ error }, { data: approval }] = await Promise.all([
    supabase.rpc("decide_approval", {
      approval_id: id,
      approve: text(fd, "decision", 10) === "approve",
      note: text(fd, "note", 500) || null,
    }),
    supabase.from("approvals").select("kind, workspaces(slug)").eq("id", id).maybeSingle(),
  ]);
  // An approved page version goes live now, so the cached public page expires.
  const wsSlug = (approval?.workspaces as { slug?: string } | null)?.slug;
  if (!error && approval?.kind === "page.publish" && wsSlug) expireLandingPages(wsSlug);
  refresh();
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
