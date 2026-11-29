import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

// Public tracked link: records the click (country and referring site only) and redirects.
export async function GET(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  if (!/^[A-Za-z0-9_-]{4,32}$/.test(code)) return NextResponse.redirect(new URL("/", request.nextUrl.origin));
  const supabase = await createClient();
  let referrer: string | null = null;
  try {
    referrer = request.headers.get("referer") ? new URL(request.headers.get("referer")!).hostname : null;
  } catch {
    referrer = null;
  }
  const { data } = await supabase.rpc("follow_link", {
    link_code: code,
    click_country: request.headers.get("x-vercel-ip-country"),
    click_referrer: referrer,
  });
  const destination = typeof data === "string" && /^https?:\/\//.test(data) ? data : "/";
  return NextResponse.redirect(new URL(destination, request.nextUrl.origin), 302);
}
