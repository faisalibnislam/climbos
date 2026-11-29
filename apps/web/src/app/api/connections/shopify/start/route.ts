import { NextResponse, type NextRequest } from "next/server";
import { normalizeShopDomain, shopifyAuthorizeUrl } from "@climbos/commerce/oauth";
import { backToMoney, newState, rememberFlow, shopifyApp } from "@/lib/commerce-connect";
import { workspaceBySlug } from "@/lib/workspaces";

// Sends the store owner to their own Shopify admin to approve climbOS (read
// scopes, offline token). The customer only types their store address.
// See @climbos/commerce/oauth for the docs this follows.
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const slug = request.nextUrl.searchParams.get("ws") ?? "";
  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") return NextResponse.redirect(new URL("/app", origin));
  const app = shopifyApp();
  if (!app) return backToMoney(origin, slug, "error=unavailable");
  const shop = normalizeShopDomain(request.nextUrl.searchParams.get("shop") ?? "");
  if (!shop) return backToMoney(origin, slug, "error=shopify-address");

  const state = newState();
  await rememberFlow("c_shopify", { state, slug, shop }, origin);
  return NextResponse.redirect(shopifyAuthorizeUrl({ shop, clientId: app.clientId, redirectUri: `${origin}/api/connections/shopify/callback`, state }));
}
