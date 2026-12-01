import { NextResponse, type NextRequest } from "next/server";
import { CLIMBOS_LOCAL, supabaseUrl } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  if (CLIMBOS_LOCAL) {
    // The Mac app: the engine signs out of Google sign-in (the climbOS sign-in service) and takes the window back to
    // its sign-in screen; this page waits at /__climbos/signed-out until it does. Local data stays.
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (token) {
      await fetch(`${supabaseUrl()}/__climbos/session/signout`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => null);
    }
    await supabase.auth.signOut();
    return NextResponse.redirect(new URL("/__climbos/signed-out", request.nextUrl.origin), { status: 303 });
  }
  await supabase.auth.signOut();
  return NextResponse.redirect(new URL("/", request.nextUrl.origin), { status: 303 });
}
