import { NextResponse, type NextRequest } from "next/server";
import { backToMoney, sha256Hex, takeFlow } from "@/lib/commerce-connect";
import { createClient } from "@/lib/supabase/server";

// Where the store owner's browser lands after WooCommerce's approval page
// (success=1|0, user_id). The keys arrived at the callback just before this;
// here we only check this browser started the request and report how it went.
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const params = request.nextUrl.searchParams;
  const flow = await takeFlow("c_woo");
  const slug = flow.slug ?? "";
  if (!slug) return NextResponse.redirect(new URL("/app", origin));
  if (!flow.token || flow.token !== params.get("user_id")) return backToMoney(origin, slug, "error=expired");
  if (params.get("success") !== "1") return backToMoney(origin, slug, "error=cancelled");

  const supabase = await createClient();
  const { data: status } = await supabase.rpc("commerce_link_status", { token_hash_in: sha256Hex(flow.token) });
  if (status === "connected") return backToMoney(origin, slug, "connected=woocommerce");
  if (status === "pending") return backToMoney(origin, slug, "error=woo-no-keys");
  return backToMoney(origin, slug, "error=expired");
}
