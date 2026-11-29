import { NextResponse, type NextRequest } from "next/server";
import { normalizeWooSiteUrl, wooAuthorizeUrl } from "@climbos/commerce/oauth";
import { createDnsHostCheck } from "@climbos/seo";
import { backToMoney, newState, rememberFlow, sha256Hex, wooAvailable } from "@/lib/commerce-connect";
import { fromThisSite } from "@/lib/same-origin";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

// Sends the store owner to their own WordPress to approve read-only access
// for climbOS (WooCommerce's /wc-auth/v1/authorize). The store then posts the
// new keys to our callback; the customer only types their store address.
// The user_id we hand WooCommerce is a random single-use token; only its hash
// is stored (commerce_link_requests). See @climbos/commerce/oauth.
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const slug = request.nextUrl.searchParams.get("ws") ?? "";
  // Only a click on the Money page may start this; a link on another site could otherwise
  // start a link request and send the browser to a store of its choosing.
  if (!fromThisSite(request.headers, origin)) return NextResponse.redirect(new URL("/app", origin));
  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") return NextResponse.redirect(new URL("/app", origin));
  if (!wooAvailable(origin)) return backToMoney(origin, slug, "error=unavailable");
  const siteUrl = normalizeWooSiteUrl(request.nextUrl.searchParams.get("site") ?? "");
  if (!siteUrl) return backToMoney(origin, slug, "error=woo-address");
  // A public https host that resolves only to public addresses (fails closed when it doesn't resolve).
  if (!(await createDnsHostCheck()(new URL(siteUrl).hostname))) return backToMoney(origin, slug, "error=woo-address");

  const token = newState() + newState();
  const supabase = await createClient();
  const { error } = await supabase.rpc("begin_commerce_link", { ws: ws.id, provider_in: "woocommerce", site_url_in: siteUrl, token_hash_in: sha256Hex(token) });
  if (error) {
    console.error("[money] begin_commerce_link failed", error.message);
    return backToMoney(origin, slug, "error=failed&provider=woocommerce");
  }
  await rememberFlow("c_woo", { token, slug }, origin);
  return NextResponse.redirect(
    wooAuthorizeUrl({
      siteUrl,
      appName: "climbOS",
      userId: token,
      returnUrl: `${origin}/api/connections/woocommerce/return`,
      callbackUrl: `${origin}/api/connections/woocommerce/callback`,
    }),
  );
}
