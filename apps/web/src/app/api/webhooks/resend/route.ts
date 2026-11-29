import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { eventType, waitForReceipt, type ResendEvent } from "@/lib/resend-events";
import { verifySvix } from "@/lib/svix";

// Resend delivery webhooks. Verifies the Svix signature (RESEND_WEBHOOK_SECRET),
// then records the event once. Bounces (permanent ones) and spam complaints
// mark the receipt and put the address on the workspace's suppression list.
// Writes go through record_email_event() with the service-role client.
// Payload: { type, created_at, data: { email_id, to: [...], bounce?: { type:
// "Permanent" | "Temporary", subType, message } } }.
// checked 2026-11-29 against https://resend.com/docs/webhooks/emails/bounced
// and https://resend.com/docs/dashboard/webhooks/event-types

const MAX_BODY = 256 * 1024;

export async function POST(request: NextRequest) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "Webhooks are not configured." }, { status: 503 });

  const body = await request.text();
  if (body.length > MAX_BODY) return NextResponse.json({ error: "Too large." }, { status: 413 });
  const ok = verifySvix(
    secret,
    {
      id: request.headers.get("svix-id"),
      timestamp: request.headers.get("svix-timestamp"),
      signature: request.headers.get("svix-signature"),
    },
    body,
  );
  if (!ok) return NextResponse.json({ error: "Invalid signature." }, { status: 401 });

  let event: ResendEvent;
  try {
    event = JSON.parse(body) as ResendEvent;
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }
  const type = eventType(event);
  const messageId = event.data?.email_id;
  if (!type || typeof messageId !== "string") return NextResponse.json({ ok: true, ignored: true });

  const admin = createAdminClient();
  // Resend retries on non-2xx, so a missing key is reported as unavailable.
  if (!admin) return NextResponse.json({ error: "Storage is not configured." }, { status: 503 });

  // An event that beat its receipt is retried by Resend instead of being recorded
  // without one (which would lose the bounce's suppression).
  if (waitForReceipt(type, event.created_at)) {
    const { data: receipt, error: lookupError } = await admin.from("message_receipts").select("id").eq("provider_message_id", messageId).maybeSingle();
    if (lookupError) return NextResponse.json({ error: "Couldn't record the event." }, { status: 500 });
    if (!receipt) return NextResponse.json({ error: "Receipt not saved yet; retry later." }, { status: 503 });
  }

  const to = Array.isArray(event.data?.to) ? event.data?.to[0] : event.data?.to;
  const { error } = await admin.rpc("record_email_event", {
    evt_provider: "resend",
    evt_id: request.headers.get("svix-id"),
    evt_type: type,
    evt_message_id: messageId,
    evt_address: typeof to === "string" ? to.slice(0, 320) : null,
    // Keep only what's needed: no message content.
    evt_payload: { type: event.type, created_at: event.created_at ?? null, bounce: event.data?.bounce ?? null },
  });
  if (error) return NextResponse.json({ error: "Couldn't record the event." }, { status: 500 });
  return NextResponse.json({ ok: true });
}
