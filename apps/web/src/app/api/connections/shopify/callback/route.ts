import { type NextRequest } from "next/server";
import { isShopDomain, shopifyExchangeCode, verifyShopifyQueryHmac } from "@climbos/commerce/oauth";
import { backToMoney, shopifyApp, takeFlow } from "@/lib/commerce-connect";
import { seal } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

// Finishes a Shopify install: checks Shopify's hmac, our state and the shop,
// trades the code for an expiring offline token, and saves it sealed. Tokens
// are never logged.
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const params = request.nextUrl.searchParams;
  const flow = await takeFlow("c_shopify");
  const slug = flow.slug ?? "";
  const app = shopifyApp();
  if (!app) return backToMoney(origin, slug, "error=unavailable");
  const shop = params.get("shop") ?? "";
  if (!verifyShopifyQueryHmac(params, app.clientSecret) || !flow.state || flow.state !== params.get("state") || !isShopDomain(shop) || shop !== flow.shop) {
    return backToMoney(origin, slug, "error=expired");
  }
  const code = params.get("code");
  if (!code) return backToMoney(origin, slug, "error=cancelled");

  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") return backToMoney(origin, slug, "error=permission");

  try {
    const token = await shopifyExchangeCode({ shop, clientId: app.clientId, clientSecret: app.clientSecret, code });
    const name = await shopName(shop, token.accessToken);
    const supabase = await createClient();
    const { error } = await supabase.rpc("save_connection", {
      ws: ws.id,
      provider_in: "shopify",
      external_id_in: shop,
      label: name ?? shop,
      scopes_in: token.scope.split(",").map((s) => s.trim()).filter(Boolean),
      secret: seal(JSON.stringify(token)),
      settings_in: { shop },
    });
    if (error) throw new Error(error.message);
    return backToMoney(origin, slug, "connected=shopify");
  } catch (e) {
    console.error("[money] shopify connect failed", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    return backToMoney(origin, slug, "error=failed&provider=shopify");
  }
}

/** The store's name for the connection label; the domain when Shopify doesn't say. */
async function shopName(shop: string, accessToken: string): Promise<string | null> {
  try {
    const res = await fetch(`https://${shop}/admin/api/2025-10/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-shopify-access-token": accessToken },
      body: JSON.stringify({ query: "{ shop { name } }" }),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    const body = (await res.json()) as { data?: { shop?: { name?: string } } };
    const name = body.data?.shop?.name?.trim();
    return name ? name.slice(0, 120) : null;
  } catch {
    return null;
  }
}
