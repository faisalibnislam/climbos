// @/lib/supabase/server in the desktop bundle. Shared server code (page
// loaders, lib helpers such as workspaceBySlug and myWorkspaces) keeps
// calling createClient() and currentUser(); in the window they are the
// browser client and the signed-in person from its session.
import type { SupabaseClient } from "@supabase/supabase-js";
import { cache } from "./cache";
import { db } from "./client";

export async function createClient(): Promise<SupabaseClient> {
  return db();
}

/** The signed-in person's id and email, from the session's verified claims, or null. Remembered until the next navigation. */
export const currentUser = cache(async (): Promise<{ id: string; email: string | null } | null> => {
  const { data } = await db().auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) return null;
  return { id: claims.sub, email: (claims.email as string | undefined) ?? null };
});
