import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { site } from "@/server/cloud";
import { begin, COOKIE, googleOn, macChallenge } from "@/server/google";
import { isMacApp } from "@/server/session";

/** Sends the browser to Google. Google refuses to sign in inside an app's own window, so the Mac app opens this in a system sign-in window, with its challenge. */
export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams, mac = macChallenge(p.get("mac"));
  if (!googleOn() || isMacApp(request.headers)) return NextResponse.redirect(`${site()}/sign-in?google=off`);
  const { url, cookie } = begin(p.get("next") ?? "/app", mac);
  (await cookies()).set(COOKIE.name, cookie, COOKIE.options);
  return NextResponse.redirect(url);
}
