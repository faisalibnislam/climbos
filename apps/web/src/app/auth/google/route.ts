import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { site } from "@/server/cloud";
import { begin, COOKIE, googleOn } from "@/server/google";
import { isMacApp } from "@/server/session";

/** Sends the browser to Google. Google refuses to sign in inside apps, so the Mac app keeps the password. */
export async function GET(request: NextRequest) {
  if (!googleOn() || isMacApp(request.headers)) return NextResponse.redirect(`${site()}/sign-in?google=off`);
  const { url, cookie } = begin(request.nextUrl.searchParams.get("next") ?? "/app");
  (await cookies()).set(COOKIE.name, cookie, COOKIE.options);
  return NextResponse.redirect(url);
}
