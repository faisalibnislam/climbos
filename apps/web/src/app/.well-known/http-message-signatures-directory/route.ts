import { directory } from "@/server/bot-directory";

/** The public half of the key climbOS signs its visits with, for firewalls that check who is visiting. See docs/ops/web-bot-auth.md. */
export function GET() {
  const d = directory(process.env.WEB_BOT_AUTH_DIRECTORY);
  if (!d) return new Response(null, { status: 404 });
  return new Response(JSON.stringify({ keys: d.keys }), { headers: { "content-type": "application/http-message-signatures-directory+json", "cache-control": "public, max-age=3600", ...d.signed } });
}
