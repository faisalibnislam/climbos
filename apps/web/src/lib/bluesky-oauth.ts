import "server-only";
import {
  JoseKey,
  NodeOAuthClient,
  requestLocalLock,
  type NodeSavedSession,
  type NodeSavedState,
} from "@atproto/oauth-client-node";
import { BLUESKY_OAUTH_KID, blueskyClientMetadata, blueskyOriginOk } from "@climbos/social";
import { safeFetchWrap } from "@atproto-labs/fetch-node";

// Bluesky sign-in (AT Protocol OAuth) with the official client,
// @atproto/oauth-client-node: it resolves the handle or server, does PAR,
// PKCE (S256) and DPoP, and checks the token response comes from the
// account's own authorization server. climbOS is a confidential client: its
// metadata is served at APP_URL + /api/connections/bluesky/client-metadata.json
// and it signs token requests with BLUESKY_OAUTH_PRIVATE_KEY (an ES256 key,
// PKCS#8 PEM or JWK JSON; the public half is at .../jwks.json).
// checked 2026-11-29 against https://atproto.com/specs/oauth and the client's README
// (https://github.com/bluesky-social/atproto/tree/main/packages/oauth/oauth-client-node).
//
// Nothing is kept in server memory between requests: the short-lived
// authorization state rides in a sealed httpOnly cookie, and the session the
// callback receives is sealed into the connection row.

const env = (n: string) => process.env[n]?.trim() || "";

/** The public https origin climbOS's client_id lives on (APP_URL). */
export const blueskyOrigin = () => env("APP_URL").replace(/\/+$/, "");

export function blueskyConfigured(): boolean {
  return Boolean(env("BLUESKY_OAUTH_PRIVATE_KEY") && env("CONNECTIONS_KEY")) && blueskyOriginOk(blueskyOrigin());
}

// Handles, DID documents and the account's server are named by whoever signs in, so
// every request the client makes (and every redirect hop) goes through the
// atproto SSRF guard: https only, public unicast addresses checked at connect
// time (no DNS rebinding), no custom ports, a 512 kB answer cap and a timeout.
let guarded: typeof fetch | null = null;
export function blueskyFetch(): typeof fetch {
  guarded ??= safeFetchWrap({ allowImplicitRedirect: true, timeout: 15_000 }) as unknown as typeof fetch;
  return guarded;
}

let keys: Promise<JoseKey[]> | null = null;
function keyset(): Promise<JoseKey[]> {
  keys ??= JoseKey.fromImportable(env("BLUESKY_OAUTH_PRIVATE_KEY").replace(/\\n/g, "\n"), BLUESKY_OAUTH_KID).then((k) => [k]);
  return keys;
}

/** The metadata document. Needs no key; throws when APP_URL isn't public https. */
export const clientMetadata = () => blueskyClientMetadata(blueskyOrigin());

/** The public key set Bluesky checks our client assertions with. */
export async function publicJwks() {
  const k = await keyset();
  return { keys: k.map((x) => x.publicJwk).filter(Boolean) };
}

/**
 * A client for one request. `state` holds the authorization flow's saved
 * state (from and for the cookie); `onSession` receives the session the
 * callback creates.
 */
export async function blueskyClient(o: { state: Map<string, NodeSavedState>; onSession?: (sub: string, s: NodeSavedSession) => void }) {
  const sessions = new Map<string, NodeSavedSession>();
  return new NodeOAuthClient({
    clientMetadata: clientMetadata(),
    fetch: blueskyFetch(),
    keyset: await keyset(),
    requestLock: requestLocalLock,
    stateStore: {
      get: async (k) => o.state.get(k),
      set: async (k, v) => void o.state.set(k, v),
      del: async (k) => void o.state.delete(k),
    },
    sessionStore: {
      get: async (sub) => sessions.get(sub),
      set: async (sub, s) => {
        sessions.set(sub, s);
        o.onSession?.(sub, s);
      },
      del: async (sub) => void sessions.delete(sub),
    },
  });
}
