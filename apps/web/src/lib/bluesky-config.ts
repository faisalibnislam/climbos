import { blueskyOriginOk } from "@climbos/social";
import { presenceEnv } from "@/lib/deployment-env";

// Whether Bluesky sign-in is set up, without loading the OAuth client
// (lib/bluesky-oauth.ts pulls in Node-only packages). Pages that only show
// the Connect button read this, so they also render in the desktop app.

const env = (n: string) => process.env[n]?.trim() || "";

/** The public https origin climbOS's client_id lives on (APP_URL). */
export const blueskyOrigin = () => env("APP_URL").replace(/\/+$/, "");

/** Presence of the key (presenceEnv), and a public https origin. */
export function blueskyConfigured(): boolean {
  const set = presenceEnv();
  return Boolean(set.BLUESKY_OAUTH_PRIVATE_KEY?.trim() && set.CONNECTIONS_KEY?.trim()) && blueskyOriginOk(blueskyOrigin());
}
