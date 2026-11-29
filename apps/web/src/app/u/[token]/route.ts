import { type NextRequest } from "next/server";
import { escapeHtml, verifyUnsubscribeToken } from "@climbos/messaging";
import { createAdminClient } from "@/lib/supabase/admin";

// Public unsubscribe link from every journey email.
// GET shows a confirmation page (link scanners open GETs, so a GET never
// unsubscribes). POST unsubscribes: either our own confirm button, or the
// mailbox's one-click request (RFC 8058, body "List-Unsubscribe=One-Click").
// The token is HMAC-signed with UNSUBSCRIBE_SECRET; only a valid token reaches
// unsubscribe_contact(), which does nothing but unsubscribe that one contact.

type Ctx = { params: Promise<{ token: string }> };

const HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
};

function verify(token: string) {
  const secret = process.env.UNSUBSCRIBE_SECRET;
  if (!secret || secret.length < 32) return { error: "config" as const };
  const ids = verifyUnsubscribeToken(secret, token);
  return ids ? { ids } : { error: "invalid" as const };
}

function page(status: number, title: string, body: string, form = ""): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; --bg:#f7f7f4; --card:#fff; --fg:#1a1a1a; --muted:#5c5c57; --line:#e4e4de; --btn:#C3EF88; --btn-ink:#1f2a12; }
  @media (prefers-color-scheme: dark) { :root { --bg:#111110; --card:#1b1b19; --fg:#f2f2ee; --muted:#a3a39c; --line:#2c2c29; } }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:var(--bg); color:var(--fg);
    font:15px/1.5 -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; padding:16px; box-sizing:border-box; }
  main { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:28px; max-width:420px; width:100%; }
  h1 { font-size:19px; margin:0 0 8px; } p { margin:0 0 16px; color:var(--muted); }
  button { font:inherit; font-weight:600; border:0; border-radius:8px; padding:9px 16px; background:var(--btn); color:var(--btn-ink); cursor:pointer; }
  button:hover { filter:brightness(0.96); }
</style></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${body}</p>${form}</main></body></html>`;
  return new Response(html, { status, headers: { ...HEADERS, "Content-Type": "text/html; charset=utf-8" } });
}

const invalid = () => page(400, "This link doesn't work", "The unsubscribe link is incomplete or was changed. Use the link in the latest email, or reply to it and ask to be removed.");
const unavailable = () => page(503, "Try again shortly", "We couldn't process this right now. Please try the link again in a few minutes, or reply to the email and ask to be removed.");

export async function GET(_request: NextRequest, { params }: Ctx) {
  const { token } = await params;
  if (token === "preview") {
    return page(200, "Unsubscribe", "This is a preview link. In a real email, this page lets the person unsubscribe with one click.");
  }
  const v = verify(token);
  if (v.error === "config") return unavailable();
  if (v.error) return invalid();
  return page(
    200,
    "Unsubscribe from these emails?",
    "You'll stop getting marketing emails from this business. It takes effect straight away.",
    `<form method="post"><input type="hidden" name="confirm" value="1"><button type="submit">Unsubscribe</button></form>`,
  );
}

export async function POST(request: NextRequest, { params }: Ctx) {
  const { token } = await params;
  const raw = (await request.text().catch(() => "")).slice(0, 2000);
  const oneClick = new URLSearchParams(raw).get("List-Unsubscribe") === "One-Click";
  const v = verify(token);
  if (v.error) {
    if (oneClick) return new Response(v.error === "config" ? "Unavailable" : "Invalid link", { status: v.error === "config" ? 503 : 400, headers: HEADERS });
    return v.error === "config" ? unavailable() : invalid();
  }

  // The signed token is the authority here; unsubscribe_contact runs with the service role only.
  const supabase = createAdminClient();
  if (!supabase) {
    if (oneClick) return new Response("Unavailable", { status: 503, headers: HEADERS });
    return unavailable();
  }
  const { data, error } = await supabase.rpc("unsubscribe_contact", { ws: v.ids.workspaceId, contact: v.ids.contactId });
  if (error) {
    if (oneClick) return new Response("Unavailable", { status: 503, headers: HEADERS });
    return unavailable();
  }
  // A contact that no longer exists is already not emailed: report success either way.
  if (oneClick) return new Response("Unsubscribed", { status: 200, headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
  const name = typeof data === "string" && data ? escapeHtml(data) : "this business";
  return page(200, "You're unsubscribed", `You won't get any more marketing emails from ${name}. If this was a mistake, reply to one of their emails and ask to be added back.`);
}
