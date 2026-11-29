import { NextResponse, type NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  SUBSCRIPTION_EVENTS,
  customerFrom,
  packForProduct,
  parseOrder,
  parsePolarEvent,
  parseSubscription,
  planForProduct,
  refundedShare,
  productMap,
  verifyPolarWebhook,
  workspaceFrom,
  type PolarEvent,
} from "@/lib/polar";

// Polar webhooks. Verifies the Standard Webhooks signature
// (POLAR_WEBHOOK_SECRET), records the delivery once by its webhook-id, then:
//   subscription.created/updated/active/canceled/uncanceled/revoked/
//   past_due/paused/resumed/cycled
//     -> apply_subscription(): plan, status, period, credits for the period
//   order.paid for a credit pack -> add_topup_credits(), once per order
//   order.refunded for a credit pack -> refund_topup_credits(): takes back the
//     refunded share of its credits (never below a zero balance)
// Polar retries any non-2xx (or no answer within 10 s) up to 10 times and
// disables the endpoint after 10 failed events in a row, so storage problems
// answer 5xx and events we can't use answer 200. Writes go through
// service-role database functions.
// checked 2026-11-29 against https://polar.sh/docs/integrate/webhooks/delivery

const MAX_BODY = 512 * 1024;

export async function POST(request: NextRequest) {
  const secret = process.env.POLAR_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "Webhooks are not configured." }, { status: 503 });

  const body = await request.text();
  if (body.length > MAX_BODY) return NextResponse.json({ error: "Too large." }, { status: 413 });
  const eventId = request.headers.get("webhook-id");
  const ok = verifyPolarWebhook(
    secret,
    { id: eventId, timestamp: request.headers.get("webhook-timestamp"), signature: request.headers.get("webhook-signature") },
    body,
  );
  // Polar suggests 403 for a failed signature or timestamp check.
  if (!ok || !eventId) return NextResponse.json({ error: "Invalid signature." }, { status: 403 });

  const event = parsePolarEvent(body);
  if (!event) return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });

  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "Storage is not configured." }, { status: 503 });

  const handled = (SUBSCRIPTION_EVENTS as readonly string[]).includes(event.type) || event.type === "order.paid" || event.type === "order.refunded";
  const ws = handled ? await resolveWorkspace(admin, event) : null;

  // Keep a trimmed summary only: no names, addresses or payment details.
  const summary = { type: event.type, object_id: typeof event.data.id === "string" ? event.data.id : null };
  const { data: fresh, error: recErr } = await admin.rpc("record_billing_event", {
    evt_id: eventId.slice(0, 200),
    evt_type: event.type.slice(0, 100),
    ws,
    evt_payload: summary,
  });
  if (recErr) return NextResponse.json({ error: "Couldn't record the event." }, { status: 500 });
  if (fresh === false) return NextResponse.json({ ok: true, duplicate: true });

  if (handled && ws) {
    const result = await handle(admin, event, ws);
    if (result === "error") return NextResponse.json({ error: "Couldn't apply the event." }, { status: 500 });
  }
  await admin.rpc("finish_billing_event", { evt_id: eventId.slice(0, 200) });
  return NextResponse.json({ ok: true, ignored: !handled || !ws });
}

async function resolveWorkspace(admin: SupabaseClient, event: PolarEvent): Promise<string | null> {
  const fromPayload = workspaceFrom(event.data);
  if (fromPayload) {
    const { data } = await admin.from("workspaces").select("id").eq("id", fromPayload).maybeSingle();
    if (data) return fromPayload;
  }
  const customerId = customerFrom(event.data).id;
  if (!customerId) return null;
  const { data } = await admin.from("billing_customers").select("workspace_id").eq("polar_customer_id", customerId).maybeSingle();
  return (data?.workspace_id as string | undefined) ?? null;
}

async function handle(admin: SupabaseClient, event: PolarEvent, ws: string): Promise<"done" | "ignored" | "error"> {
  const products = await productMap();
  const customer = customerFrom(event.data);

  if (event.type === "order.refunded") {
    const order = parseOrder(event.data);
    const share = refundedShare(event.data);
    if (!order || share === null || !packForProduct(products, order.productId)) return "ignored";
    const { error } = await admin.rpc("refund_topup_credits", { ws, order_id: order.orderId, refunded_share: share });
    return error ? "error" : "done";
  }

  if (event.type === "order.paid") {
    const order = parseOrder(event.data);
    // Subscription orders (create, cycle, update) are covered by subscription events.
    if (!order || (order.billingReason && order.billingReason !== "purchase")) return "ignored";
    const pack = packForProduct(products, order.productId);
    if (!pack) return "ignored";
    if (customer.id) {
      const { error } = await admin.rpc("link_billing_customer", { ws, customer_id: customer.id, customer_email: customer.email });
      if (error) return "error";
    }
    const { error } = await admin.rpc("add_topup_credits", { ws, order_id: order.orderId, credits: pack.credits });
    return error ? "error" : "done";
  }

  const sub = parseSubscription(event.type, event.data);
  if (!sub) return "ignored";
  const plan = planForProduct(products, sub.productId);
  if (!plan) return "ignored";
  const { error } = await admin.rpc("apply_subscription", {
    ws,
    sub_id: sub.subId,
    plan_in: plan,
    status_in: sub.status,
    customer_id: sub.customerId,
    product_id_in: sub.productId,
    interval_in: sub.interval,
    period_start: sub.periodStart,
    period_end: sub.periodEnd,
    cancel_at_period_end_in: sub.cancelAtPeriodEnd,
    cancel_at_in: sub.cancelAt,
    canceled_at_in: sub.canceledAt,
    ended_at_in: sub.endedAt,
    modified_at_in: sub.modifiedAt,
  });
  if (error) return "error";
  if (customer.id && customer.email) {
    await admin.rpc("link_billing_customer", { ws, customer_id: customer.id, customer_email: customer.email });
  }
  return "done";
}
