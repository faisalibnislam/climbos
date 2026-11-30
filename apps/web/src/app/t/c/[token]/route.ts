import { readTrackingToken } from "@climbos/outreach/tracking";
import { createAdminClient } from "@/lib/supabase/admin";

// Link tracking for outreach emails (optional per campaign). The token is
// signed and carries the exact link that was in the email, so this can never
// be used to send someone to a link climbOS didn't send.

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const secret = process.env.UNSUBSCRIBE_SECRET ?? "";
  const t = secret.length >= 32 ? readTrackingToken(secret, token) : null;
  if (!t || t.kind !== "c" || !t.url) return new Response("This link isn't valid.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const admin = createAdminClient();
  await admin
    ?.rpc("record_outreach_tracking", { rfc: t.messageId, kind_in: "c" })
    .then(
      () => undefined,
      () => undefined,
    );
  // Buying intent: a click through to the workspace's pricing page, landing page or website is a visit by a known person.
  await admin
    ?.rpc("record_intent_visit", { rfc: t.messageId, url: t.url })
    .then(
      () => undefined,
      () => undefined,
    );
  return new Response(null, { status: 302, headers: { Location: t.url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
