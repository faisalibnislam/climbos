import "server-only";
import type { FetchLike, OAuthClient, OAuthNetwork } from "@climbos/social";
import { presenceEnv } from "@/lib/deployment-env";

// Which social OAuth apps are set up on this server. Each network needs a
// developer app registered by the owner; until its env is set the
// connections page says so and offers no Connect button.

const ENV: Record<OAuthNetwork, { id: string[]; secret: string[] }> = {
  linkedin: { id: ["LINKEDIN_CLIENT_ID"], secret: ["LINKEDIN_CLIENT_SECRET"] },
  x: { id: ["X_CLIENT_ID"], secret: ["X_CLIENT_SECRET"] },
  facebook: { id: ["META_APP_ID"], secret: ["META_APP_SECRET"] },
  // Threads apps have their own id and secret inside a Meta app; the Meta app's are used if they aren't set.
  threads: { id: ["THREADS_APP_ID", "META_APP_ID"], secret: ["THREADS_APP_SECRET", "META_APP_SECRET"] },
};

const first = (names: string[]) => names.map((n) => process.env[n]?.trim()).find(Boolean) ?? "";

/** The env names a network needs, for the "needs setup" note. */
export const oauthEnvNames = (network: OAuthNetwork) => [ENV[network].id[0]!, ENV[network].secret[0]!];

/** Presence only (presenceEnv: the server's environment, or the names the desktop engine reports). */
export function oauthConfigured(network: OAuthNetwork): boolean {
  const env = presenceEnv();
  const has = (names: string[]) => names.some((n) => env[n]?.trim());
  return Boolean(has(ENV[network].id) && has(ENV[network].secret) && env.CONNECTIONS_KEY);
}

export const socialRedirectUri = (origin: string, network: OAuthNetwork) => `${origin}/api/connections/social/${network}/callback`;

export function oauthClient(network: OAuthNetwork, origin: string): OAuthClient | null {
  if (!oauthConfigured(network)) return null;
  return { clientId: first(ENV[network].id), clientSecret: first(ENV[network].secret), redirectUri: socialRedirectUri(origin, network) };
}

/** Node's fetch as the social package's FetchLike, with a time limit. */
export const socialFetch: FetchLike = (url, init) =>
  fetch(url, { ...init, body: init?.body as BodyInit | undefined, signal: AbortSignal.timeout(30_000), cache: "no-store" }) as never;
