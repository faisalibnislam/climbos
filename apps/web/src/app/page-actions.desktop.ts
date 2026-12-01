// Desktop twin of page-actions.ts (docs/stage4-conversion.md, "Actions").
// The editor's actions only use the signed-in person's client and RPCs, so
// they run as they are (there is no public page cache in the Mac app to
// expire). The public side: a view is counted with the window's client
// (record_page_view is open to everyone), and a lead form goes through the
// engine (/__climbos/engage/landing-form), because only the service role
// may call submit_landing_form.
import { EngineError, engineApi } from "@/desktop/data/engine";
import { withValues } from "@/lib/form-values";
import { findBlock, PAGE_SLUG, WORKSPACE_SLUG, type PageData } from "@/lib/landing";
import { sha256Hex } from "@/lib/sha256";
import { createClient } from "@/lib/supabase/server";
import type { FormState } from "./actions";

export const DESKTOP_AS_IS = ["createPage", "savePageData", "savePageSettings", "requestPublish", "unpublishPage", "deletePage", "deleteSubmission"] as const;

const s = (fd: FormData, k: string, max = 300) => String(fd.get(k) ?? "").trim().slice(0, max);

/** Our own function messages are written for people; others aren't (as page-actions.ts). */
function dbError(message: string | undefined, fallback: string): string {
  if (
    message &&
    /^(Add at least|This version is already|Only owners|Page not found|This page isn't|Fill in|The (name|email|phone|message) is too long|Leave an email|Enter a valid|Too many responses)/.test(message)
  ) {
    return message;
  }
  return fallback;
}

export async function submitLandingForm(_: FormState, fd: FormData): Promise<FormState> {
  const wsSlug = s(fd, "ws", 60);
  const page = s(fd, "page", 70);
  // Bots fill the hidden field; tell them it worked and keep nothing.
  if (s(fd, "company_website", 200)) return { ok: "Thanks, we've got your message." };
  if (!WORKSPACE_SLUG.test(wsSlug) || !PAGE_SLUG.test(page)) return withValues(fd, { error: "This page isn't taking responses right now." });
  const supabase = await createClient();
  const { data } = await supabase.rpc("get_published_page", { ws_slug: wsSlug, page_slug: page });
  const live = Array.isArray(data) ? (data[0] as { data: PageData } | undefined) : undefined;
  if (!live) return withValues(fd, { error: "This page isn't taking responses right now." });
  // The form's settings come from the approved page, not the form.
  const block = findBlock(live.data, s(fd, "block", 80), "LeadForm");
  if (!block) return withValues(fd, { error: "This form has changed. Reload the page and try again." });
  const props = block.props as Record<string, unknown>;

  const fields: Record<string, string> = { email: s(fd, "email", 254) };
  if (props.showName) fields.name = s(fd, "name", 200);
  if (props.showPhone) fields.phone = s(fd, "phone", 40);
  if (props.showMessage) fields.message = s(fd, "message", 5000);
  if (!fields.email) return withValues(fd, { error: "Enter your email address." });

  try {
    await engineApi("/__climbos/engage/landing-form", {
      wsSlug,
      page,
      block: s(fd, "block", 80),
      fields,
      enquiryConsent: fd.get("consent") === "on",
      marketingConsent: fd.get("marketing") === "on",
      uaHash: sha256Hex(navigator.userAgent.slice(0, 512)),
    });
  } catch (e) {
    return withValues(fd, { error: dbError(e instanceof EngineError ? e.message : undefined, "We couldn't send that. Please try again.") });
  }
  const thanks = typeof props.successMessage === "string" && props.successMessage.trim() ? props.successMessage.trim() : "Thanks, we'll be in touch soon.";
  return { ok: thanks.slice(0, 500) };
}

/** Counts one view. Only increments a daily counter; nothing about the visitor is stored. */
export async function recordPageView(wsSlug: string, page: string): Promise<void> {
  const w = String(wsSlug).slice(0, 60);
  const p = String(page).slice(0, 70);
  if (!WORKSPACE_SLUG.test(w) || !PAGE_SLUG.test(p)) return;
  await (await createClient()).rpc("record_page_view", { ws_slug: w, page_slug: p });
}
