// What is stored (sealed, never in plain text) for each connected account,
// and how a stored connection becomes a publisher.

import { NETWORKS, type Network } from "./rules";
import { NotConnectedError, type FetchLike } from "./types";

export interface OAuthToken {
  accessToken: string;
  refreshToken?: string;
  /** ISO time the access token stops working, when the network says. */
  expiresAt?: string;
}

export type BlueskyCredentials = { network: "bluesky"; identifier: string; appPassword: string; service?: string };
/** author is a person or organisation URN: urn:li:person:abc or urn:li:organization:123. */
export type LinkedInCredentials = OAuthToken & { network: "linkedin"; author: string };
export type XCredentials = OAuthToken & { network: "x"; userId: string; username?: string };
/** A Page access token (from a long-lived user token, so it doesn't expire on its own). */
export type FacebookCredentials = { network: "facebook"; pageId: string; pageAccessToken: string; pageName?: string };
/** An Instagram professional account linked to a Facebook Page; posts with the Page's token. */
export type InstagramCredentials = { network: "instagram"; igUserId: string; accessToken: string; username?: string };
export type ThreadsCredentials = OAuthToken & { network: "threads"; userId: string; username?: string };

export type SocialCredentials =
  | BlueskyCredentials
  | LinkedInCredentials
  | XCredentials
  | FacebookCredentials
  | InstagramCredentials
  | ThreadsCredentials;

/** The connections.provider value for a network (prefixed so it can't clash with ads or analytics connections). */
export const providerFor = (network: Network) => `social_${network}`;

export function networkForProvider(provider: string): Network | null {
  const n = provider.startsWith("social_") ? provider.slice(7) : "";
  return (NETWORKS as readonly string[]).includes(n) ? (n as Network) : null;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);

/** Reads stored credentials, checking they belong to `network`. Throws NotConnectedError when they don't fit. */
export function parseCredentials(network: Network, raw: string): SocialCredentials {
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new NotConnectedError(network);
  }
  if (v.network !== network) throw new NotConnectedError(network);
  const need = (...keys: string[]) => {
    for (const k of keys) if (!str(v[k])) throw new NotConnectedError(network);
  };
  switch (network) {
    case "bluesky":
      need("identifier", "appPassword");
      break;
    case "linkedin":
      need("accessToken", "author");
      break;
    case "x":
      need("accessToken", "userId");
      break;
    case "facebook":
      need("pageId", "pageAccessToken");
      break;
    case "instagram":
      need("igUserId", "accessToken");
      break;
    case "threads":
      need("accessToken", "userId");
      break;
  }
  return v as unknown as SocialCredentials;
}

export interface PublisherDeps {
  fetch: FetchLike;
  now?: () => Date;
  /** Waits between status checks while a network processes media. */
  sleep?: (ms: number) => Promise<void>;
}
