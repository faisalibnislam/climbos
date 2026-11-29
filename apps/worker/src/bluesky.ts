// Opens a connected Bluesky account's AT Protocol OAuth session for posting.
//
// The web app ran the sign-in and sealed the official client's session (DPoP
// key, token set) into the connection. Here the same client
// (@atproto/oauth-client-node, same metadata and key as the web app) restores
// it: requests go to the account's PDS with DPoP-bound tokens, and an expired
// access token is refreshed with our signed client assertion. Every refresh
// rotates the refresh token, so the new session is saved straight away
// through `persist`. A session Bluesky has ended becomes a 401 PublishError,
// which marks the connection as needing a reconnect.
// checked 2026-11-29 against https://atproto.com/specs/oauth and
// https://github.com/bluesky-social/atproto/tree/main/packages/oauth/oauth-client-node

import {
  JoseKey,
  NodeOAuthClient,
  requestLocalLock,
  TokenInvalidError,
  TokenRefreshError,
  TokenRevokedError,
  type NodeSavedSession,
} from "@atproto/oauth-client-node";
import { BLUESKY_OAUTH_KID, blueskyClientMetadata, PublishError, type BlueskyCredentials, type BlueskySession, type FetchResponse } from "@climbos/social";

export type BlueskySessionOpener = (creds: BlueskyCredentials, persist: (next: BlueskyCredentials) => Promise<void>) => Promise<BlueskySession>;

const SIGNED_OUT = "Bluesky signed climbOS out of this account. Reconnect it.";

const signedOut = (e: unknown) => e instanceof TokenRefreshError || e instanceof TokenRevokedError || e instanceof TokenInvalidError;

export function makeBlueskyOpener(cfg: { appUrl: string; privateKey: string }): BlueskySessionOpener {
  const metadata = blueskyClientMetadata(cfg.appUrl);
  let keys: Promise<JoseKey[]> | null = null;
  const keyset = () => (keys ??= JoseKey.fromImportable(cfg.privateKey.replace(/\\n/g, "\n"), BLUESKY_OAUTH_KID).then((k) => [k]));

  return async (creds, persist) => {
    let current = creds.session as unknown as NodeSavedSession | undefined;
    const client = new NodeOAuthClient({
      clientMetadata: metadata,
      keyset: await keyset(),
      // One worker process; graphile runs one publish_due_posts at a time (the posts are leased).
      requestLock: requestLocalLock,
      // Sign-in never happens here.
      stateStore: { get: async () => undefined, set: async () => {}, del: async () => {} },
      sessionStore: {
        get: async (sub) => (sub === creds.did ? current : undefined),
        set: async (sub, s) => {
          if (sub !== creds.did) return;
          current = s;
          await persist({ ...creds, session: s as unknown as Record<string, unknown> });
        },
        del: async () => {
          current = undefined;
        },
      },
    });

    let session;
    try {
      session = await client.restore(creds.did, "auto");
    } catch (e) {
      if (signedOut(e)) throw new PublishError("bluesky", SIGNED_OUT, 401);
      throw e;
    }
    const info = await session.getTokenInfo(false);
    return {
      did: creds.did,
      handle: creds.handle,
      pds: info.aud,
      xrpc: async (path, init) => {
        try {
          const res = await session.fetchHandler(path, {
            method: init?.method ?? "GET",
            headers: init?.headers,
            body: init?.body as RequestInit["body"],
            signal: AbortSignal.timeout(5 * 60_000),
          });
          return res as unknown as FetchResponse;
        } catch (e) {
          if (signedOut(e)) throw new PublishError("bluesky", SIGNED_OUT, 401);
          throw e;
        }
      },
    };
  };
}
