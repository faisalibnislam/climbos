import { redirect } from "next/navigation";
import { safeNext } from "@/lib/safe-next";
import { currentUser } from "@/lib/supabase/server";
import { supabaseConfigured } from "@/lib/supabase/env";

/** Someone already signed in skips the sign-in page and goes straight back into climbOS. */
export async function SignedInRedirect({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  if (!supabaseConfigured()) return null;
  const [{ next, error }, user] = await Promise.all([searchParams, currentUser()]);
  // Keep the page when it's showing a sign-in error, so the message isn't lost.
  if (user && !error) redirect(safeNext(next));
  return null;
}
