import { NextResponse, type NextRequest } from "next/server";
import { normalizeWooSiteUrl, parseWooCallback } from "@climbos/commerce/oauth";
import { sha256Hex } from "@/lib/commerce-connect";
import { seal, WOO_SECRET_PURPOSE } from "@/lib/secrets";
import { createAdminClient } from "@/lib/supabase/admin";

// Where a WooCommerce store posts the read-only keys after its owner clicks
// Approve. The post comes from the store's server, not the browser, so it is
// matched to the request an editor started by the single-use user_id token
// (only its hash is stored). The keys are sealed straight away and never
// logged. Answers 200 only when they were saved; anything else tells the
// store the hand-over failed.
// checked 2026-11-29 against https://woocommerce.github.io/woocommerce-rest-api-docs/#rest-api-keys

const MAX_BODY = 8 * 1024;

export async function POST(request: NextRequest) {
  const body = await request.text();
  if (body.length > MAX_BODY) return NextResponse.json({ error: "Too large." }, { status: 413 });
  const keys = parseWooCallback(body);
  if (!keys) return NextResponse.json({ error: "Expected read-only keys." }, { status: 400 });

  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "Not available." }, { status: 503 });
  const tokenHash = sha256Hex(keys.userId);
  const { data: pending } = await admin
    .from("commerce_link_requests")
    .select("site_url")
    .eq("token_hash", tokenHash)
    .is("completed_at", null)
    .gte("expires_at", new Date().toISOString())
    .maybeSingle();
  if (!pending) return NextResponse.json({ error: "Unknown or expired request." }, { status: 400 });

  // Re-check the address saved when the link started; it is sealed with the keys so the
  // sync never reads it from settings an editor could change.
  const siteUrl = normalizeWooSiteUrl(String(pending.site_url ?? ""));
  if (!siteUrl) return NextResponse.json({ error: "Unknown or expired request." }, { status: 400 });
  const host = new URL(siteUrl).host;
  let secret: string;
  try {
    secret = seal(JSON.stringify({ consumerKey: keys.consumerKey, consumerSecret: keys.consumerSecret, keyId: keys.keyId, siteUrl }), WOO_SECRET_PURPOSE);
  } catch {
    return NextResponse.json({ error: "Not available." }, { status: 503 });
  }
  const { data: id, error } = await admin.rpc("complete_woocommerce_link", {
    token_hash_in: tokenHash,
    external_id_in: host,
    label: host,
    secret,
    settings_in: keys.keyId ? { keyId: keys.keyId } : {},
  });
  if (error) {
    console.error("[money] complete_woocommerce_link failed", error.message);
    return NextResponse.json({ error: "Try again." }, { status: 503 });
  }
  if (!id) return NextResponse.json({ error: "Unknown or expired request." }, { status: 400 });
  return NextResponse.json({ ok: true });
}
