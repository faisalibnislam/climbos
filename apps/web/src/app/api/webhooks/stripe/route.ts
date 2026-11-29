import { NextResponse, type NextRequest } from "next/server";
import { STRIPE_UNINSTALL_EVENTS, verifyStripeSignature } from "@climbos/commerce/oauth";
import { createAdminClient } from "@/lib/supabase/admin";

// Stripe events for climbOS's Stripe App, from a webhook endpoint that
// listens to events on connected accounts. When an account uninstalls the
// app (account.application.deauthorized, apps.install.deleted), its
// connections lose their stored details and show as needing a reconnect;
// numbers already synced stay. Signed with STRIPE_WEBHOOK_SECRET.
// checked 2026-11-29 against https://docs.stripe.com/stripe-apps/build-backend#receive-events
// and https://docs.stripe.com/webhooks#verify-manually

const MAX_BODY = 256 * 1024;

export async function POST(request: NextRequest) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret) return NextResponse.json({ error: "Webhooks are not configured." }, { status: 503 });
  const body = await request.text();
  if (body.length > MAX_BODY) return NextResponse.json({ error: "Too large." }, { status: 413 });
  if (!verifyStripeSignature(body, request.headers.get("stripe-signature"), secret)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 400 });
  }
  let event: { type?: unknown; account?: unknown };
  try {
    event = JSON.parse(body) as typeof event;
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }
  const account = typeof event.account === "string" ? event.account : "";
  if (!(STRIPE_UNINSTALL_EVENTS as readonly unknown[]).includes(event.type) || !/^acct_[A-Za-z0-9]{6,}$/.test(account)) {
    return NextResponse.json({ ok: true });
  }
  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "Storage is not configured." }, { status: 503 });
  const { error } = await admin.rpc("revoke_provider_connections", {
    provider_in: "stripe",
    external_id_in: account,
    reason: "climbOS was removed from this Stripe account. Connect it again to keep syncing.",
  });
  if (error) {
    console.error("[stripe webhook] storage failed", error.message);
    return NextResponse.json({ error: "Try again." }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}
