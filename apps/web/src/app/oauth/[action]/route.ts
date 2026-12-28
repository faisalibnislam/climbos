// The two programs-only steps of connecting an app: registering it, and swapping codes for tokens. The person's step is /connect.
import { cloud, CloudError } from "@/server/cloud";
import { ipOf } from "@/server/session";
import { lost } from "@/server/lost";

const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store", "access-control-allow-origin": "*" } });
export async function POST(request: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  try {
    if (action === "register") {
      const b = ((await request.json()) ?? {}) as { client_name?: unknown; redirect_uris?: unknown }, redirects = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String) : [];
      const r = await cloud("keys.register", { name: String(b.client_name ?? ""), redirects, ip: ipOf(request.headers) });
      return answer({ client_id: r.client, client_name: String(b.client_name ?? "An app"), redirect_uris: redirects, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }, 201);
    }
    if (action === "token") {
      const f = new URLSearchParams(await request.text()), kind = f.get("grant_type"), client = f.get("client_id") ?? "";
      if (kind !== "authorization_code" && kind !== "refresh_token") return answer({ error: "unsupported_grant_type" }, 400);
      const t = await cloud("keys.exchange", kind === "refresh_token" ? { kind: "refresh", secret: f.get("refresh_token") ?? "", client } : { kind: "code", secret: f.get("code") ?? "", client, redirect: f.get("redirect_uri") ?? "", verifier: f.get("code_verifier") ?? "" });
      return t.ok ? answer({ access_token: t.access, token_type: "Bearer", expires_in: t.expiresIn, refresh_token: t.refresh, scope: t.scopes.join(" ") }) : answer({ error: "invalid_grant" }, 400);
    }
    if (action === "revoke") {
      const f = new URLSearchParams(await request.text()), secret = f.get("token"), client = f.get("client_id");
      if (!secret) return answer({ error: "invalid_request" }, 400);
      await cloud("keys.giveBack", { secret, ...(client ? { client } : {}) });
      return new Response(null, { status: 200, headers: { "cache-control": "no-store", "access-control-allow-origin": "*" } });
    }
    return new Response(null, { status: 404 });
  } catch (e) {
    if (e instanceof CloudError) return answer({ error: e.code === "invalid_redirect_uri" ? e.code : "invalid_request", error_description: e.message }, e.code === "slow_down" ? 429 : 400);
    if (e instanceof SyntaxError) return answer({ error: "invalid_client_metadata" }, 400);
    lost("oauth", e);
    return answer({ error: "server_error" }, 500);
  }
}
export const OPTIONS = () => new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type, authorization, mcp-protocol-version" } });
