import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

// Accepts an invite for the signed-in person (proxy.ts sends signed-out people to sign in first).
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const supabase = await createClient();
  const hash = createHash("sha256").update(token).digest("hex");
  const { data: workspaceId, error } = await supabase.rpc("accept_invite", { token_hash_in: hash });

  const origin = request.nextUrl.origin;
  if (error || !workspaceId) {
    const url = new URL("/app", origin);
    return NextResponse.redirect(url);
  }
  const { data: ws } = await supabase.from("workspaces").select("slug").eq("id", workspaceId).maybeSingle();
  return NextResponse.redirect(new URL(ws ? `/app/${ws.slug}` : "/app", origin));
}
