import { readTrackingToken } from "@climbos/outreach/tracking";
import { createAdminClient } from "@/lib/supabase/admin";

// Open tracking for outreach emails (off by default; a campaign turns it on).
// A signed token names the email; the pixel is the same either way.

const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const HEADERS = { "Content-Type": "image/gif", "Cache-Control": "no-store, max-age=0", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const secret = process.env.UNSUBSCRIBE_SECRET ?? "";
  const t = secret.length >= 32 ? readTrackingToken(secret, token) : null;
  if (t?.kind === "o") {
    await createAdminClient()
      ?.rpc("record_outreach_tracking", { rfc: t.messageId, kind_in: "o" })
      .then(
        () => undefined,
        () => undefined,
      );
  }
  return new Response(PIXEL, { headers: HEADERS });
}
