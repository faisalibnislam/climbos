import { blueskyOriginOk } from "@climbos/social";

// Whether Bluesky sign-in is set up, without loading the OAuth client
// (lib/bluesky-oauth.ts pulls in Node-only packages). Pages that only show
// the Connect button read this, so they also render in the desktop app.

const env = (n: string) => process.env[n]?.trim() || "";

/** The public https origin climbOS's client_id lives on (APP_URL). */
export const blueskyOrigin = () => env("APP_URL").replace(/\/+$/, "");

export function blueskyConfigured(): boolean {
  return Boolean(env("BLUESKY_OAUTH_PRIVATE_KEY") && env("CONNECTIONS_KEY")) && blueskyOriginOk(blueskyOrigin());
}
