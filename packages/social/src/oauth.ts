// OAuth for the networks that need an app registered with them: LinkedIn, X,
// Meta (Facebook Pages and Instagram in one flow) and Threads. Pure functions
// with injected fetch: callers keep the state, the PKCE verifier and the
// client secret on the server, and seal whatever comes back before storing it.

import type { FacebookCredentials, InstagramCredentials, LinkedInCredentials, SocialCredentials, ThreadsCredentials, XCredentials } from "./credentials";
import { base64, form, json, query, utf8Bytes } from "./http";
import { GRAPH, GRAPH_VERSION } from "./meta";
import type { Network } from "./rules";
import { PublishError, type FetchLike } from "./types";

/** The OAuth flows. "facebook" connects Facebook Pages and their linked Instagram accounts. */
export const OAUTH_NETWORKS = ["linkedin", "x", "facebook", "threads"] as const;
export type OAuthNetwork = (typeof OAUTH_NETWORKS)[number];

export const isOAuthNetwork = (v: string): v is OAuthNetwork => (OAUTH_NETWORKS as readonly string[]).includes(v);

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export const OAUTH_SCOPES: Record<OAuthNetwork, string[]> = {
  // w_organization_social too once the app has Community Management access, to post as a Page.
  linkedin: ["openid", "profile", "w_member_social"],
  x: ["tweet.read", "tweet.write", "users.read", "media.write", "offline.access"],
  facebook: ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "business_management", "instagram_basic", "instagram_content_publish"],
  threads: ["threads_basic", "threads_content_publish"],
};

/** Where to send the person to approve access. X needs a PKCE challenge (S256). */
export function authorizationUrl(network: OAuthNetwork, client: OAuthClient, state: string, codeChallenge?: string): string {
  const scopes = OAUTH_SCOPES[network];
  switch (network) {
    case "linkedin":
      return `https://www.linkedin.com/oauth/v2/authorization${query({ response_type: "code", client_id: client.clientId, redirect_uri: client.redirectUri, state, scope: scopes.join(" ") })}`;
    case "x":
      if (!codeChallenge) throw new Error("X needs a PKCE code challenge.");
      return `https://x.com/i/oauth2/authorize${query({
        response_type: "code",
        client_id: client.clientId,
        redirect_uri: client.redirectUri,
        scope: scopes.join(" "),
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      })}`;
    case "facebook":
      return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth${query({ client_id: client.clientId, redirect_uri: client.redirectUri, state, response_type: "code", scope: scopes.join(",") })}`;
    case "threads":
      return `https://threads.net/oauth/authorize${query({ client_id: client.clientId, redirect_uri: client.redirectUri, scope: scopes.join(","), response_type: "code", state })}`;
  }
}

export interface ConnectedAccount {
  network: Network;
  /** The network's id for the account (connections.external_id). */
  externalId: string;
  /** What people see, like "@acme" or the Page name. */
  label: string;
  scopes: string[];
  credentials: SocialCredentials;
}

type Deps = { fetch: FetchLike; now?: () => Date; codeVerifier?: string };

const expiry = (now: Date, seconds: unknown) => (typeof seconds === "number" && seconds > 0 ? new Date(now.getTime() + seconds * 1000).toISOString() : undefined);
const postForm = (f: FetchLike, url: string, params: Record<string, string | undefined>, headers: Record<string, string> = {}) =>
  f(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", ...headers }, body: form(params) });
const basic = (c: OAuthClient) => `Basic ${base64(utf8Bytes(`${c.clientId}:${c.clientSecret}`))}`;

/** Trades the code from the callback for tokens, then finds the accounts they can post to. */
export async function exchangeCode(network: OAuthNetwork, client: OAuthClient, code: string, deps: Deps): Promise<ConnectedAccount[]> {
  const f = deps.fetch;
  const now = (deps.now ?? (() => new Date()))();
  switch (network) {
    case "linkedin": {
      const t = await json<{ access_token: string; expires_in?: number; refresh_token?: string; scope?: string }>(
        "linkedin",
        "LinkedIn",
        await postForm(f, "https://www.linkedin.com/oauth/v2/accessToken", {
          grant_type: "authorization_code",
          code,
          redirect_uri: client.redirectUri,
          client_id: client.clientId,
          client_secret: client.clientSecret,
        }),
      );
      const me = await json<{ sub: string; name?: string }>("linkedin", "LinkedIn", await f("https://api.linkedin.com/v2/userinfo", { method: "GET", headers: { authorization: `Bearer ${t.access_token}` } }));
      const credentials: LinkedInCredentials = {
        network: "linkedin",
        author: `urn:li:person:${me.sub}`,
        accessToken: t.access_token,
        refreshToken: t.refresh_token,
        expiresAt: expiry(now, t.expires_in),
      };
      return [{ network: "linkedin", externalId: me.sub, label: me.name ?? "LinkedIn member", scopes: (t.scope ?? OAUTH_SCOPES.linkedin.join(" ")).split(/[ ,]+/), credentials }];
    }
    case "x": {
      if (!deps.codeVerifier) throw new PublishError("x", "The sign-in expired. Try connecting again.");
      const t = await json<{ access_token: string; refresh_token?: string; expires_in?: number; scope?: string }>(
        "x",
        "X",
        await postForm(
          f,
          "https://api.x.com/2/oauth2/token",
          { grant_type: "authorization_code", code, redirect_uri: client.redirectUri, code_verifier: deps.codeVerifier, client_id: client.clientId },
          { authorization: basic(client) },
        ),
      );
      const me = await json<{ data: { id: string; username: string; name?: string } }>("x", "X", await f("https://api.x.com/2/users/me", { method: "GET", headers: { authorization: `Bearer ${t.access_token}` } }));
      const credentials: XCredentials = {
        network: "x",
        userId: me.data.id,
        username: me.data.username,
        accessToken: t.access_token,
        refreshToken: t.refresh_token,
        expiresAt: expiry(now, t.expires_in),
      };
      return [{ network: "x", externalId: me.data.id, label: `@${me.data.username}`, scopes: (t.scope ?? "").split(" ").filter(Boolean), credentials }];
    }
    case "facebook": {
      const short = await json<{ access_token: string }>(
        "facebook",
        "Facebook",
        await f(`${GRAPH}/oauth/access_token${query({ client_id: client.clientId, redirect_uri: client.redirectUri, client_secret: client.clientSecret, code })}`, { method: "GET" }),
      );
      // A long-lived user token gives Page tokens that don't expire on their own.
      const long = await json<{ access_token: string }>(
        "facebook",
        "Facebook",
        await f(
          `${GRAPH}/oauth/access_token${query({ grant_type: "fb_exchange_token", client_id: client.clientId, client_secret: client.clientSecret, fb_exchange_token: short.access_token })}`,
          { method: "GET" },
        ),
      );
      const pages = await json<{ data: { id: string; name: string; access_token: string; instagram_business_account?: { id: string; username?: string } }[] }>(
        "facebook",
        "Facebook",
        await f(`${GRAPH}/me/accounts${query({ fields: "id,name,access_token,instagram_business_account{id,username}", limit: 100, access_token: long.access_token })}`, { method: "GET" }),
      );
      const out: ConnectedAccount[] = [];
      for (const p of pages.data ?? []) {
        const fb: FacebookCredentials = { network: "facebook", pageId: p.id, pageAccessToken: p.access_token, pageName: p.name };
        out.push({ network: "facebook", externalId: p.id, label: p.name, scopes: OAUTH_SCOPES.facebook, credentials: fb });
        const ig = p.instagram_business_account;
        if (ig?.id) {
          const igc: InstagramCredentials = { network: "instagram", igUserId: ig.id, accessToken: p.access_token, username: ig.username };
          out.push({ network: "instagram", externalId: ig.id, label: ig.username ? `@${ig.username}` : `Instagram for ${p.name}`, scopes: OAUTH_SCOPES.facebook, credentials: igc });
        }
      }
      return out;
    }
    case "threads": {
      const short = await json<{ access_token: string; user_id?: string | number }>(
        "threads",
        "Threads",
        await postForm(f, "https://graph.threads.net/oauth/access_token", {
          client_id: client.clientId,
          client_secret: client.clientSecret,
          grant_type: "authorization_code",
          redirect_uri: client.redirectUri,
          code,
        }),
      );
      const long = await json<{ access_token: string; expires_in?: number }>(
        "threads",
        "Threads",
        await f(`https://graph.threads.net/access_token${query({ grant_type: "th_exchange_token", client_secret: client.clientSecret, access_token: short.access_token })}`, { method: "GET" }),
      );
      const me = await json<{ id: string; username?: string }>(
        "threads",
        "Threads",
        await f(`https://graph.threads.net/v1.0/me${query({ fields: "id,username", access_token: long.access_token })}`, { method: "GET" }),
      );
      const credentials: ThreadsCredentials = { network: "threads", userId: me.id, username: me.username, accessToken: long.access_token, expiresAt: expiry(now, long.expires_in) };
      return [{ network: "threads", externalId: me.id, label: me.username ? `@${me.username}` : "Threads account", scopes: OAUTH_SCOPES.threads, credentials }];
    }
  }
}

export type RefreshClients = Partial<Record<"linkedin" | "x", Pick<OAuthClient, "clientId" | "clientSecret">>>;

/**
 * Fresh credentials when the access token is about to run out and the network
 * lets us renew it; null when nothing needs doing. Throws when the token has
 * already expired and can't be renewed (the account must be reconnected).
 */
export async function refreshCredentials(creds: SocialCredentials, clients: RefreshClients, deps: { fetch: FetchLike; now?: () => Date }): Promise<SocialCredentials | null> {
  if (creds.network === "bluesky" || creds.network === "facebook" || creds.network === "instagram" || !creds.expiresAt) return null;
  const now = (deps.now ?? (() => new Date()))();
  const left = new Date(creds.expiresAt).getTime() - now.getTime();
  // X tokens last two hours; Threads and LinkedIn tokens about 60 days.
  const soon = creds.network === "x" ? 5 * 60_000 : 7 * 86_400_000;
  if (left > soon) return null;
  const f = deps.fetch;
  const expired = () => {
    if (left <= 0) throw new PublishError(creds.network, "The connection has expired. Reconnect the account.", 401);
    return null;
  };

  if (creds.network === "threads") {
    // Long-lived Threads tokens renew themselves with no client secret, once they are a day old.
    const t = await json<{ access_token: string; expires_in?: number }>(
      "threads",
      "Threads",
      await f(`https://graph.threads.net/refresh_access_token${query({ grant_type: "th_refresh_token", access_token: creds.accessToken })}`, { method: "GET" }),
    );
    return { ...creds, accessToken: t.access_token, expiresAt: expiry(now, t.expires_in) };
  }

  const client = clients[creds.network];
  if (!creds.refreshToken || !client) return expired();
  if (creds.network === "x") {
    const t = await json<{ access_token: string; refresh_token?: string; expires_in?: number }>(
      "x",
      "X",
      await postForm(
        f,
        "https://api.x.com/2/oauth2/token",
        { grant_type: "refresh_token", refresh_token: creds.refreshToken, client_id: client.clientId },
        { authorization: basic({ ...client, redirectUri: "" }) },
      ),
    );
    // X rotates refresh tokens: the old one stops working.
    return { ...creds, accessToken: t.access_token, refreshToken: t.refresh_token ?? creds.refreshToken, expiresAt: expiry(now, t.expires_in) };
  }
  const t = await json<{ access_token: string; refresh_token?: string; expires_in?: number }>(
    "linkedin",
    "LinkedIn",
    await postForm(f, "https://www.linkedin.com/oauth/v2/accessToken", {
      grant_type: "refresh_token",
      refresh_token: creds.refreshToken,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    }),
  );
  return { ...creds, accessToken: t.access_token, refreshToken: t.refresh_token ?? creds.refreshToken, expiresAt: expiry(now, t.expires_in) };
}

/** Checks a Bluesky handle and app password by logging in; returns the account's DID and handle. */
export async function verifyBluesky(identifier: string, appPassword: string, deps: { fetch: FetchLike; service?: string }): Promise<{ did: string; handle: string }> {
  const service = (deps.service ?? "https://bsky.social").replace(/\/+$/, "");
  const res = await deps.fetch(`${service}/xrpc/com.atproto.server.createSession`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identifier, password: appPassword }),
  });
  if (res.status === 401 || res.status === 400) throw new PublishError("bluesky", "Bluesky didn't accept that handle and app password.", res.status);
  const s = await json<{ did: string; handle: string }>("bluesky", "Bluesky", res);
  return { did: s.did, handle: s.handle };
}
