// @/lib/supabase/server in the desktop bundle. Shared server code (page
// loaders, lib helpers such as workspaceBySlug and myWorkspaces) keeps
// calling createClient() and currentUser(); in the window they are the
// browser client and the signed-in person from its session.
import type { SupabaseClient } from "@supabase/supabase-js";
import { cache } from "./cache";
import { db, onAppScheme } from "./client";

export async function createClient(): Promise<SupabaseClient> {
  return db();
}

/**
 * The signed-in person's id and email, or null. Remembered until the next navigation. On climbos:// there is no
 * session in the page: the person is the one the window says is signed in on this Mac (/auth/v1/user, answered by
 * the background window as that person). On 127.0.0.1 it is the session cookie's verified claims.
 */
export const currentUser = cache(async (): Promise<{ id: string; email: string | null } | null> => {
  if (onAppScheme()) {
    const { data } = await db().auth.getUser();
    return data.user?.id ? { id: data.user.id, email: data.user.email ?? null } : null;
  }
  const { data } = await db().auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) return null;
  return { id: claims.sub, email: (claims.email as string | undefined) ?? null };
});
