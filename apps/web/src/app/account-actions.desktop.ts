// Desktop twin of account-actions.ts (docs/stage4-conversion.md, "Actions").
//
// Deleting a workspace is one database function as the person. Deleting the
// account needs the engine (apps/mac/src/engine/desktop-api/admin.ts,
// /__climbos/account/delete): it checks the person can leave, removes their
// photos and sign-in record, then signs this Mac out.
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { EngineError, engineApi } from "@/desktop/data/engine";
import type { FormState } from "./actions";

/** Deletes a workspace and everything in it. Owners only; they type its name to confirm. */
export async function deleteWorkspace(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role !== "owner") return { error: "Only an Owner or Admin can delete it." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_workspace", { ws: ws.id, confirm_name: String(fd.get("confirm") ?? "") });
  if (error) {
    if (/exactly|live ad campaigns/.test(error.message)) return { error: error.message };
    return { error: "We couldn't delete the workspace." };
  }
  // A full load: the sidebar and workspace switcher forget it, and /app opens the next workspace (or onboarding).
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load on purpose (see above)
  window.location.assign("/app");
  return { ok: "Workspace deleted" };
}

/** Deletes the signed-in person's account, unless they're the team's Owner and others are on the team. */
export async function deleteMyAccount(_: FormState, fd: FormData): Promise<FormState> {
  if (String(fd.get("confirm") ?? "").trim().toLowerCase() !== "delete my account") return { error: 'Type "delete my account" to confirm.' };
  try {
    await engineApi("/__climbos/account/delete", { confirm: String(fd.get("confirm") ?? "") });
  } catch (e) {
    return { error: e instanceof EngineError ? e.message : "We couldn't delete your account. Try again." };
  }
  // The engine signs this Mac out; its page waits until the window shows the sign-in screen.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign("/__climbos/signed-out");
  return { ok: "Your account was deleted." };
}
