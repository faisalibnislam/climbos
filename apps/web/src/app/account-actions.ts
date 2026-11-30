"use server";

// Deleting a workspace (Settings › Danger zone) or a whole account (Settings › Sign-in & security).
//
// Account deletion path: the person first deletes or hands over every
// workspace where they are the only owner (account_deletion_blockers lists
// them; the database also refuses through keep_an_owner). Then the server
// deletes the sign-in with the service role. Their profile, memberships,
// notifications and push subscriptions go with it; rows they created stay in
// their workspaces without their name (migration 20261129320000).

import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, currentUser } from "@/lib/supabase/server";
import { AVATAR_BUCKET } from "@/lib/user-settings";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

/** Deletes a workspace and everything in it. Owners only; they type its name to confirm. */
export async function deleteWorkspace(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role !== "owner") return { error: "Only workspace owners can delete it." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_workspace", { ws: ws.id, confirm_name: String(fd.get("confirm") ?? "") });
  if (error) {
    if (/exactly|live ad campaigns/.test(error.message)) return { error: error.message };
    return { error: "We couldn't delete the workspace." };
  }
  redirect("/app");
}

/** Deletes the signed-in person's account once no workspace depends on them as its only owner. */
export async function deleteMyAccount(_: FormState, fd: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user) return { error: "Sign in first." };
  if (String(fd.get("confirm") ?? "").trim().toLowerCase() !== "delete my account") {
    return { error: 'Type "delete my account" to confirm.' };
  }
  const supabase = await createClient();
  const { data: blockers, error } = await supabase.rpc("account_deletion_blockers");
  if (error) return { error: "We couldn't check your workspaces. Try again." };
  const names = ((blockers ?? []) as { name: string }[]).map((b) => b.name);
  if (names.length) {
    return { error: `You're the only owner of ${names.join(", ")}. Delete ${names.length === 1 ? "it" : "them"} or make someone else owner first.` };
  }
  const admin = createAdminClient();
  if (!admin) return { error: "Account deletion isn't available right now." };
  // Their photos go too (Storage keeps files apart from the database rows).
  const { data: photos } = await admin.storage.from(AVATAR_BUCKET).list(user.id, { limit: 100 });
  if (photos?.length) await admin.storage.from(AVATAR_BUCKET).remove(photos.map((f) => `${user.id}/${f.name}`));
  const { error: delError } = await admin.auth.admin.deleteUser(user.id);
  if (delError) return { error: "We couldn't delete your account. Try again." };
  await supabase.auth.signOut();
  redirect("/");
}
