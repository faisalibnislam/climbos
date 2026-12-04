"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { expireLandingPages } from "@/lib/landing-cache";
import { createClient, currentUser } from "@/lib/supabase/server";
import { createPublicClient } from "@/lib/supabase/public";
import { createAdminClient } from "@/lib/supabase/admin";
import { sha256Hex } from "@/lib/sha256";
import { withValues } from "@/lib/form-values";
import { workspaceBySlug } from "@/lib/workspaces";
import {
  findBlock,
  isPageData,
  MAX_DATA_BYTES,
  PAGE_SLUG,
  pageSlug,
  THEME_COLOR,
  WORKSPACE_SLUG,
  type PageData,
} from "@/lib/landing";
import { PAGE_TEMPLATES, templateData, type TemplateKey } from "@/lib/landing-templates";
import type { FormState } from "./actions";
import { trashOne, withTrashed } from "@/lib/trash";

const s = (fd: FormData, k: string, max = 300) => String(fd.get(k) ?? "").trim().slice(0, max);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function editable(slug: string) {
  const ws = await workspaceBySlug(slug.slice(0, 60));
  if (!ws || ws.role === "viewer") return null;
  return ws;
}

/** Our own function and trigger messages are written for people; others aren't. */
function dbError(message: string | undefined, fallback: string): string {
  if (
    message &&
    /^(Add at least|This version is already|Only owners|Page not found|This page isn't|Fill in|The (name|email|phone|message) is too long|Leave an email|Enter a valid|Too many responses)/.test(message)
  ) {
    return message;
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// Editor (signed in; row-level security checks every write as well)
// ---------------------------------------------------------------------------

export async function createPage(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(s(fd, "slug", 60));
  if (!ws) return { error: "Only people on the team can create pages." };
  const key = s(fd, "template", 30) as TemplateKey;
  const template = PAGE_TEMPLATES.find((t) => t.key === key);
  if (!template) return { error: "Pick a starting point." };
  const title = s(fd, "title", 120) || template.label;
  const slug = pageSlug(s(fd, "page_slug", 60) || title);
  if (!PAGE_SLUG.test(slug)) return { error: "Use letters, numbers and dashes for the address." };

  const user = await currentUser();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("landing_pages")
    .insert({
      workspace_id: ws.id,
      slug,
      title,
      template: key,
      data: templateData(key, ws.name),
      theme_color: template.theme,
      seo_title: title.slice(0, 70),
      created_by: user?.id,
    })
    .select("id")
    .single();
  if (error?.code === "23505") return { error: `You already have a page at /${slug}. Pick another address.` };
  if (error || !data) return { error: "We couldn't create the page." };
  redirect(`/app/${ws.slug}/pages/${data.id}/edit`);
}

/** Saves the Puck document. Called from the editor with the whole document. */
export async function savePageData(slug: string, id: string, data: unknown): Promise<{ error?: string; savedAt?: string }> {
  const ws = await editable(String(slug));
  if (!ws) return { error: "Only people on the team can change pages." };
  if (!UUID.test(String(id))) return { error: "Page not found." };
  if (!isPageData(data)) return { error: "That page couldn't be read. Reload and try again." };
  const json = JSON.stringify(data);
  if (new TextEncoder().encode(json).length > MAX_DATA_BYTES) return { error: "This page is too big to save. Remove some blocks." };
  const supabase = await createClient();
  const { data: row, error } = await supabase
    .from("landing_pages")
    .update({ data: JSON.parse(json) as PageData })
    .eq("id", id)
    .eq("workspace_id", ws.id)
    .select("updated_at")
    .maybeSingle();
  if (error || !row) return { error: "We couldn't save the page." };
  return { savedAt: row.updated_at as string };
}

export async function savePageSettings(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(s(fd, "slug", 60));
  if (!ws) return { error: "Only people on the team can change pages." };
  const id = s(fd, "id", 60);
  if (!UUID.test(id)) return { error: "Page not found." };
  const title = s(fd, "title", 120);
  if (!title) return { error: "Give the page a name." };
  const slug = pageSlug(s(fd, "page_slug", 60));
  if (!PAGE_SLUG.test(slug)) return { error: "Use letters, numbers and dashes for the address." };
  const theme = s(fd, "theme_color", 7);
  if (!THEME_COLOR.test(theme)) return { error: "Pick a theme colour like #2f3c29." };
  const seoTitle = s(fd, "seo_title", 70);
  const seoDescription = s(fd, "seo_description", 200);

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("landing_pages")
    .update({ title, slug, theme_color: theme.toLowerCase(), seo_title: seoTitle || null, seo_description: seoDescription || null })
    .eq("id", id)
    .eq("workspace_id", ws.id)
    .select("id")
    .maybeSingle();
  if (error?.code === "23505") return { error: `You already have a page at /${slug}.` };
  if (error || !data) return { error: "We couldn't save the settings." };
  // The address may have changed, which moves a live page at once.
  expireLandingPages(ws.slug);
  refresh();
  return { ok: "Saved. Changes reach the live page after the next approved publish." };
}

export async function requestPublish(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(s(fd, "slug", 60));
  if (!ws) return { error: "Only people on the team can ask to publish." };
  const id = s(fd, "id", 60);
  if (!UUID.test(id)) return { error: "Page not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("request_page_publish", { page: id });
  if (error) return { error: dbError(error.message, "We couldn't send the request.") };
  refresh();
  return { ok: "Sent to Approvals. The page goes live once an Owner or Admin approves this exact version." };
}

export async function unpublishPage(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await editable(s(fd, "slug", 60));
  if (!ws) return { error: "Only people on the team can take pages down." };
  const id = s(fd, "id", 60);
  if (!UUID.test(id)) return { error: "Page not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("unpublish_page", { page: id });
  if (error) return { error: dbError(error.message, "We couldn't take the page down.") };
  expireLandingPages(ws.slug);
  refresh();
  return { ok: "The page is offline." };
}

export async function deletePage(fd: FormData): Promise<void> {
  const ws = await editable(s(fd, "slug", 60));
  const id = s(fd, "id", 60);
  if (!ws || !UUID.test(id)) return;
  const supabase = await createClient();
  // To the Trash for 30 days with its responses and views (migration 20261226400100); the live page goes offline now.
  const item = await trashOne(supabase, ws.id, "page", id);
  expireLandingPages(ws.slug);
  redirect(withTrashed(`/app/${ws.slug}/pages`, item));
}

export async function deleteSubmission(fd: FormData): Promise<void> {
  const ws = await editable(s(fd, "slug", 60));
  const id = s(fd, "id", 60);
  if (!ws || !UUID.test(id)) return;
  const supabase = await createClient();
  const { data: sub } = await supabase.from("page_submissions").select("page_id").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  // To the Trash for 30 days (migration 20261226400100); the responses page shows Undo.
  const item = await trashOne(supabase, ws.id, "form_response", id);
  if (!item || !sub) return refresh();
  redirect(withTrashed(`/app/${ws.slug}/pages/${(sub as { page_id: string }).page_id}/submissions`, item));
}

// ---------------------------------------------------------------------------
// Visitors (signed out; anon can only call the page functions)
// ---------------------------------------------------------------------------

type PublishedPage = { page_id: string; workspace_name: string; data: PageData; seo: Record<string, string | null> | null };

async function publishedPage(wsSlug: string, page: string): Promise<PublishedPage | null> {
  if (!WORKSPACE_SLUG.test(wsSlug) || !PAGE_SLUG.test(page)) return null;
  const { data } = await createPublicClient().rpc("get_published_page", { ws_slug: wsSlug, page_slug: page });
  const row = Array.isArray(data) ? (data[0] as PublishedPage | undefined) : undefined;
  return row ?? null;
}

export async function submitLandingForm(_: FormState, fd: FormData): Promise<FormState> {
  const wsSlug = s(fd, "ws", 60);
  const page = s(fd, "page", 70);
  // Bots fill the hidden field; tell them it worked and keep nothing.
  if (s(fd, "company_website", 200)) return { ok: "Thanks, we've got your message." };

  const live = await publishedPage(wsSlug, page);
  if (!live) return withValues(fd, { error: "This page isn't taking responses right now." });
  // The form's settings and consent wording come from the approved page, not the browser.
  const block = findBlock(live.data, s(fd, "block", 80), "LeadForm");
  if (!block) return withValues(fd, { error: "This form has changed. Reload the page and try again." });
  const props = block.props as Record<string, unknown>;

  const fields: Record<string, string> = { email: s(fd, "email", 254) };
  if (props.showName) fields.name = s(fd, "name", 200);
  if (props.showPhone) fields.phone = s(fd, "phone", 40);
  if (props.showMessage) fields.message = s(fd, "message", 5000);
  if (!fields.email) return withValues(fd, { error: "Enter your email address." });
  const enquiryConsent = fd.get("consent") === "on";
  const marketingConsent = fd.get("marketing") === "on";

  const ua = (await headers()).get("user-agent");
  const uaHash = ua ? sha256Hex(ua.slice(0, 512)) : null;

  // Only the server submits forms (service role; anon can't call it). The database reads the
  // consent wording from the published page itself and records what the person agreed to.
  const admin = createAdminClient();
  if (!admin) return withValues(fd, { error: "This page isn't taking responses right now." });
  const { error } = await admin.rpc("submit_landing_form", {
    ws_slug: wsSlug,
    page_slug: page,
    block_id: s(fd, "block", 80),
    fields,
    enquiry_consent: enquiryConsent,
    marketing_consent: marketingConsent,
    ua_hash: uaHash,
  });
  if (error) return withValues(fd, { error: dbError(error.message, "We couldn't send that. Please try again.") });
  const thanks = typeof props.successMessage === "string" && props.successMessage.trim() ? props.successMessage.trim() : "Thanks, we'll be in touch soon.";
  return { ok: thanks.slice(0, 500) };
}

/** Counts one view. Only increments a daily counter; nothing about the visitor is stored. */
export async function recordPageView(wsSlug: string, page: string): Promise<void> {
  const w = String(wsSlug).slice(0, 60);
  const p = String(page).slice(0, 70);
  if (!WORKSPACE_SLUG.test(w) || !PAGE_SLUG.test(p)) return;
  await createPublicClient().rpc("record_page_view", { ws_slug: w, page_slug: p });
}
