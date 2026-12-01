// Desktop twin of actions.ts (docs/stage4-conversion.md, "Actions"). Shared file: other areas add their own names here.
//
// Settings and Admin area: createWorkspace (onboarding, so a fresh database
// can create its first workspace; its slug suffix uses Web Crypto instead of
// node:crypto). Engage: approvals (decide, remind). Settings › Business profile
// and the sender prompt: saveBusinessField and saveSenderDetails. Those four
// only use the signed-in person's client and RPCs, so the originals run in the
// window as they are; expiring the public landing page cache becomes a data
// refresh here.
import { isMissingColumn, validTimeZone } from "@/lib/business-profile";
import { withValues } from "@/lib/form-values";
import { createClient, currentUser } from "@/lib/supabase/server";
import { slugify } from "@/lib/workspaces";
import type { FormState } from "./actions";

export const DESKTOP_AS_IS = ["decideApproval", "remindApprovers", "saveSenderDetails", "saveBusinessField"] as const;

const MODELS = new Set(["ecommerce", "local_services", "agency", "saas", "b2b", "other"]);

const text = (fd: FormData, key: string, max = 500) => String(fd.get(key) ?? "").trim().slice(0, max);

function normaliseUrl(raw: string): string | null {
  if (!raw) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return u.hostname.includes(".") ? u.toString().replace(/\/$/, "") : null;
  } catch {
    return null;
  }
}

/** Two random bytes as hex, from Web Crypto (the server used node:crypto). */
const shortSuffix = () => Array.from(crypto.getRandomValues(new Uint8Array(2)), (b) => b.toString(16).padStart(2, "0")).join("");

/** Onboarding: creates the workspace and its business profile, then opens it. Same checks and messages as the server action. */
export async function createWorkspace(_: FormState, fd: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user) return { error: "Sign in first." };
  const name = text(fd, "name", 80);
  const rawUrl = text(fd, "website", 300);
  const model = text(fd, "business_model", 40);
  const goal = text(fd, "goal", 300);
  if (!name) return withValues(fd, { error: "Give your workspace a name, usually your business name." });
  const website = normaliseUrl(rawUrl);
  if (rawUrl && !website) return withValues(fd, { error: "That website address doesn't look right. Try something like acme.com." });
  const tz = text(fd, "time_zone", 64);
  const time_zone = tz && validTimeZone(tz) ? tz : null;

  const supabase = await createClient();
  let slug = slugify(name);
  let workspaceId: string | null = null;
  for (let attempt = 0; attempt < 4 && !workspaceId; attempt++) {
    const { data, error } = await supabase.rpc("create_workspace", { ws_name: name, ws_slug: slug });
    if (!error) workspaceId = data as string;
    else if (error.code === "23505") slug = `${slugify(name).slice(0, 34)}-${shortSuffix()}`;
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
  const { error: profileError } = await supabase.from("business_profiles").update({ ...base, time_zone }).eq("workspace_id", workspaceId);
  if (isMissingColumn(profileError)) await supabase.from("business_profiles").update(base).eq("workspace_id", workspaceId);

  // A full load, so the sidebar, workspace switcher and every cached query start from the new workspace.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load on purpose (see above)
  window.location.assign(`/app/${slug}`);
  return { ok: "Workspace created" };
}
