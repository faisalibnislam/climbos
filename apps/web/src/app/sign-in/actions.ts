"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { safeNext } from "@/lib/safe-next";
import { createClient } from "@/lib/supabase/server";
import type { SignInErrorCode } from "./messages";


/**
 * Starts Google sign-in on the server: Supabase stores the PKCE verifier in a
 * cookie and hands back Google's address, which the browser is sent to. The
 * page needs no Supabase code in the browser for this.
 */
export async function signInWithGoogle(fd: FormData): Promise<void> {
  const next = safeNext(String(fd.get("next") ?? ""));
  // Next.js only runs a server action when the Origin header matches the host, so
  // this is the address the browser is on (also on previews and localhost), where
  // the verifier cookie is set and the callback must land.
  const h = await headers();
  const origin = h.get("origin") ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const redirectTo = new URL("/auth/callback", origin);
  redirectTo.searchParams.set("next", next);

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: redirectTo.toString(), skipBrowserRedirect: true },
  });
  if (error || !data.url) {
    const back = new URLSearchParams({ error: "start" satisfies SignInErrorCode });
    if (next !== "/app") back.set("next", next);
    redirect(`/sign-in?${back}`);
  }
  redirect(data.url);
}
