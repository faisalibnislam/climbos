// Bluesky (AT Protocol) OAuth: the client metadata climbOS publishes, shared
// by the web app (which runs the sign-in) and the worker (which restores the
// sessions to post). Both use the official @atproto/oauth-client-node with
// this metadata; this module only describes the client and has no dependencies.
//
// checked 2026-11-29 against
//   https://atproto.com/specs/oauth (client_id is the https URL of this JSON;
//     PAR, PKCE S256 and DPoP are required; confidential clients authenticate
//     with private_key_jwt and get sessions without an overall time limit,
//     refresh tokens up to 180 days; public clients only two weeks)
//   https://github.com/bluesky-social/atproto/tree/main/packages/oauth/oauth-client-node (README)
//
// Scope: "atproto transition:generic". transition:generic is the App
// Password level: record writes, blob uploads and service auth tokens (the
// video service needs one), without account management or DMs.

export const BLUESKY_OAUTH_SCOPE = "atproto transition:generic";

export const BLUESKY_OAUTH_PATHS = {
  metadata: "/api/connections/bluesky/client-metadata.json",
  jwks: "/api/connections/bluesky/jwks.json",
  callback: "/api/connections/bluesky/callback",
} as const;

/** The key id climbOS signs its client assertions with (BLUESKY_OAUTH_PRIVATE_KEY). */
export const BLUESKY_OAUTH_KID = "climbos-bluesky-1";

/** Where Bluesky's own accounts sign in, so most people don't type a handle. */
export const BLUESKY_ENTRYWAY = "https://bsky.social";

export interface BlueskyClientMetadata {
  client_id: string;
  client_name: string;
  client_uri: string;
  logo_uri?: string;
  tos_uri?: string;
  policy_uri?: string;
  redirect_uris: [string, ...string[]];
  scope: string;
  grant_types: ["authorization_code", "refresh_token"];
  response_types: ["code"];
  application_type: "web";
  token_endpoint_auth_method: "private_key_jwt";
  token_endpoint_auth_signing_alg: "ES256";
  dpop_bound_access_tokens: true;
  jwks_uri: string;
}

/**
 * The confidential client's metadata for a public https origin, such as
 * https://climbos.app. Throws for anything else: the spec forbids ports and
 * plain http in a web client_id.
 */
export function blueskyClientMetadata(origin: string): BlueskyClientMetadata {
  // A bare https origin: a dotted host name, no port, path, query or credentials.
  const m = /^https:\/\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\/?$/i.exec(origin.trim());
  if (!m) throw new Error("Bluesky sign-in needs the app on a public https address with no port.");
  const base = `https://${m[1]!.toLowerCase()}`;
  return {
    client_id: `${base}${BLUESKY_OAUTH_PATHS.metadata}`,
    client_name: "climbOS",
    client_uri: base,
    logo_uri: `${base}/icon.svg`,
    tos_uri: `${base}/terms`,
    policy_uri: `${base}/privacy`,
    redirect_uris: [`${base}${BLUESKY_OAUTH_PATHS.callback}`],
    scope: BLUESKY_OAUTH_SCOPE,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    application_type: "web",
    token_endpoint_auth_method: "private_key_jwt",
    token_endpoint_auth_signing_alg: "ES256",
    dpop_bound_access_tokens: true,
    jwks_uri: `${base}${BLUESKY_OAUTH_PATHS.jwks}`,
  };
}

/** True for an origin blueskyClientMetadata accepts. */
export function blueskyOriginOk(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    blueskyClientMetadata(origin);
    return true;
  } catch {
    return false;
  }
}
