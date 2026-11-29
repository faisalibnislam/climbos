import { NextResponse, type NextRequest } from "next/server";
import { isShopDomain, verifyShopifyWebhook } from "@climbos/commerce/oauth";
import { createAdminClient } from "@/lib/supabase/admin";
import { alreadyHandled, markHandled, webhookFresh } from "@/lib/webhook-replay";

// Shopify webhooks for the climbOS app, one endpoint for all topics:
//   app/uninstalled          -> the store's connections lose their token (numbers stay)
//   customers/data_request   -> recorded on the workspace audit log to answer within 30 days
//   customers/redact         -> the store's customer snapshots are deleted
//   shop/redact              -> the store's connections and Shopify numbers are deleted
// The three privacy topics are mandatory for apps on the Shopify App Store.
// Every delivery is checked against X-Shopify-Hmac-Sha256 (401 when it fails),
// must have been triggered in the last 48 hours (X-Shopify-Triggered-At) and is
// handled once per X-Shopify-Webhook-Id (webhook_receipts); it is answered 200
// once handled; storage problems answer 503 so Shopify retries.
// checked 2026-11-29 against
//   https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance
//   https://shopify.dev/docs/apps/build/webhooks/subscribe/https

const MAX_BODY = 256 * 1024;

export async function POST(request: NextRequest) {
  const secret = process.env.SHOPIFY_API_SECRET?.trim();
  const body = await request.text();
  if (body.length > MAX_BODY) return NextResponse.json({ error: "Too large." }, { status: 413 });
  if (!secret || !verifyShopifyWebhook(body, request.headers.get("x-shopify-hmac-sha256"), secret)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  }

  let payload: { shop_domain?: unknown; domain?: unknown; myshopify_domain?: unknown; data_request?: { id?: unknown } };
  try {
    payload = JSON.parse(body) as typeof payload;
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }
  // Replay protection: a signed delivery is only good while fresh, and only once.
  if (!webhookFresh(request.headers.get("x-shopify-triggered-at"))) return NextResponse.json({ error: "Stale delivery." }, { status: 400 });
  const deliveryId = (request.headers.get("x-shopify-webhook-id") ?? "").trim().slice(0, 200);
  if (!deliveryId) return NextResponse.json({ error: "Missing delivery id." }, { status: 400 });
  const topic = request.headers.get("x-shopify-topic") ?? "";
  const shop = String(request.headers.get("x-shopify-shop-domain") ?? payload.shop_domain ?? payload.myshopify_domain ?? "").toLowerCase();
  if (!isShopDomain(shop)) return NextResponse.json({ ok: true });

  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "Storage is not configured." }, { status: 503 });
  try {
    if (await alreadyHandled(admin, "shopify", deliveryId)) return NextResponse.json({ ok: true, duplicate: true });
  } catch (e) {
    console.error("[shopify webhook] replay check failed", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Try again." }, { status: 503 });
  }

  let result: { error: { message: string } | null } = { error: null };
  if (topic === "app/uninstalled") {
    result = await admin.rpc("revoke_provider_connections", {
      provider_in: "shopify",
      external_id_in: shop,
      reason: "climbOS was removed from this Shopify store. Connect it again to keep syncing.",
    });
  } else if (topic === "shop/redact") {
    result = await admin.rpc("shopify_shop_redact", { shop });
  } else if (topic === "customers/redact") {
    result = await admin.rpc("shopify_customers_redact", { shop });
  } else if (topic === "customers/data_request") {
    result = await admin.rpc("shopify_data_request", { shop, request_id: String(payload.data_request?.id ?? "") });
  }
  if (result.error) {
    console.error("[shopify webhook] storage failed", topic, result.error.message);
    return NextResponse.json({ error: "Try again." }, { status: 503 });
  }
  await markHandled(admin, "shopify", deliveryId);
  return NextResponse.json({ ok: true });
}
