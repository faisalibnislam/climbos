import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { safeNext } from "@/lib/safe-next";

const FAILED = "We couldn't finish signing you in. Please try again.";
const NO_ACCESS = "climbOS is invite-only for now. Sign in with the Google account you were invited with, or request a demo below.";
const MISSING_FUNCTION = new Set(["PGRST202", "42883"]);

function backToSignIn(origin: string, message: string) {
  const back = new URL("/sign-in", origin);
  back.searchParams.set("error", message);
  return NextResponse.redirect(back);
}

// Google sends people back here after they choose an account.
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const code = searchParams.get("code");
  const next = safeNext(searchParams.get("next"));

  if (code) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      // Invite-only (migration 20261129360000): members, staff, invited and approved
      // people get in. The Auth hook refuses everyone else before an account exists;
      // this check covers a project where the hook isn't switched on yet.
      const { data: allowed, error: checkError } = await supabase.rpc("my_access_allowed");
      if (checkError && !MISSING_FUNCTION.has(checkError.code ?? "")) {
        console.error("[auth] access check failed", checkError.code ?? "", checkError.message);
      }
      if (allowed === false) {
        const user = data.user;
        await supabase.auth.signOut();
        // A brand-new account that isn't allowed in is removed again, so it doesn't linger.
        if (user && Date.now() - new Date(user.created_at).getTime() < 10 * 60_000) {
          const result = await createAdminClient()?.auth.admin.deleteUser(user.id);
          if (result?.error) console.error("[auth] couldn't remove a refused account", result.error.message);
        }
        return backToSignIn(origin, NO_ACCESS);
      }
      return NextResponse.redirect(new URL(next, origin));
    }
  }
  // Auth refused the account (the Before User Created hook) or Google sign-in failed.
  const description = searchParams.get("error_description") ?? "";
  return backToSignIn(origin, /invite-only|sign-?ups? (are )?not allowed|signup_disabled/i.test(description) ? NO_ACCESS : FAILED);
}
