import { site } from "@/server/cloud";

const scopes = ["runs:read", "runs:write", "branding:read"];
/** How a chat app finds out where to sign in (RFC 8414 and RFC 9728). */
export async function GET(_: Request, { params }: { params: Promise<{ name: string[] }> }) {
  const name = (await params).name.join("/"), s = site(), open = { headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=3600" } };
  if (name === "oauth-protected-resource" || name === "oauth-protected-resource/api/mcp") return Response.json({ resource: `${s}/api/mcp`, authorization_servers: [s], scopes_supported: scopes, bearer_methods_supported: ["header"], resource_name: "climbOS" }, open);
  if (name === "oauth-authorization-server") return Response.json({
    issuer: s, authorization_endpoint: `${s}/connect`, token_endpoint: `${s}/oauth/token`, registration_endpoint: `${s}/oauth/register`, revocation_endpoint: `${s}/oauth/revoke`, revocation_endpoint_auth_methods_supported: ["none"], scopes_supported: scopes, response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], authorization_response_iss_parameter_supported: true,
  }, open);
  return new Response(null, { status: 404 });
}
