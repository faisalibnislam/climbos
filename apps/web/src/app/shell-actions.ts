"use server";

import { createClient, currentUser } from "@/lib/supabase/server";

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

/**
 * Records that the signed-in person opened a workspace: "last seen" for the
 * staff console (the database keeps it to once an hour) and the workspace
 * /app opens next time (written only when it changes). Called once when a
 * workspace opens, not on every render, so a save's refresh() costs nothing.
 */
export async function recordWorkspaceVisit(slug: string): Promise<void> {
  if (typeof slug !== "string" || !SLUG.test(slug)) return;
  if (!(await currentUser())) return;
  const supabase = await createClient();
  await Promise.all([supabase.rpc("touch_last_seen"), supabase.rpc("remember_workspace", { ws_slug: slug })]);
}
