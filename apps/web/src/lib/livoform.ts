import "server-only";
import { createHash, randomBytes } from "node:crypto";
import {
  exchangeLivoformCode,
  getLivoformAccount,
  listLivoformForms,
  listLivoformResponses,
  livoformBaseFrom,
  livoformClientFrom,
  livoformClientIdFrom,
  livoformResource,
  LIVOFORM_SCOPES,
  metadataDocumentUrlFrom,
  refreshLivoformTokens,
  type LivoformClient,
} from "@climbos/insights/livoform";
import { presenceEnv } from "@/lib/deployment-env";

// Livoform (forms and surveys) over OAuth: the sign-in start and callback.
// The API client and the response import are in @climbos/insights/livoform,
// shared with the worker (livoform_import job); this file reads its settings
// from process.env and adds the sign-in pieces only the web app needs.

export {
  contactsToCreate,
  feedbackRows,
  LIVOFORM_SCOPES,
  normaliseResponse,
  type LivoformAccount,
  type LivoformForm,
  type LivoformQuestion,
  type LivoformResponse,
  type LivoformTokens,
} from "@climbos/insights/livoform";

/** Livoform's site, which is both its OAuth server and its API host. */
export const livoformBase = (): string => livoformBaseFrom(process.env);

/** The address of climbOS's Client ID Metadata Document, when APP_URL is public https. */
export const metadataDocumentUrl = (): string | null => metadataDocumentUrlFrom(process.env);

/** LIVOFORM_CLIENT_ID (a registered client) when set, else the metadata document's address. */
export const livoformClientId = (): string | null => livoformClientIdFrom(process.env);

function appUrl(): string | null {
  const u = process.env.APP_URL?.trim();
  return u ? u.replace(/\/+$/, "") : null;
}

// Never served from Next's fetch cache.
const client = (): LivoformClient => livoformClientFrom(process.env, (url, init) => fetch(url, { ...init, cache: "no-store" }));

/** Where Livoform sends people back. Must match what the client registered exactly. */
export function livoformRedirectUri(origin: string): string {
  return `${appUrl() ?? origin.replace(/\/+$/, "")}/api/connections/livoform/callback`;
}

/** True when there's a client id and the token-sealing key is configured. */
export function livoformConfigured(): boolean {
  const env = presenceEnv();
  return Boolean((livoformClientId() || env.LIVOFORM_CLIENT_ID?.trim()) && env.CONNECTIONS_KEY);
}

/** The JSON served at metadataDocumentUrl(). client_id must equal the document's own address. */
export function clientMetadata(documentUrl: string) {
  const app = new URL(documentUrl).origin;
  return {
    client_id: documentUrl,
    client_name: "climbOS",
    client_uri: app,
    redirect_uris: [`${app}/api/connections/livoform/callback`],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: LIVOFORM_SCOPES.join(" "),
  };
}

/** A PKCE pair: the verifier stays in an httpOnly cookie, the challenge goes to Livoform. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url"); // 43 characters
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function authUrl(redirectUri: string, state: string, codeChallenge: string): string {
  const clientId = livoformClientId();
  if (!clientId) throw new Error("Livoform isn't set up: set APP_URL to the public https address, or LIVOFORM_CLIENT_ID.");
  const u = new URL(`${livoformBase()}/oauth/authorize`);
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", LIVOFORM_SCOPES.join(" "));
  u.searchParams.set("state", state);
  u.searchParams.set("code_challenge", codeChallenge);
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("resource", livoformResource({ base: livoformBase() }));
  return u.toString();
}

/** Livoform adds `iss` to the redirect (RFC 9207); when present it must be Livoform. */
export function issuerOk(iss: string | null): boolean {
  return iss === null || iss.replace(/\/+$/, "") === livoformBase();
}

export const exchangeCode = (code: string, redirectUri: string, codeVerifier: string) => exchangeLivoformCode(client(), code, redirectUri, codeVerifier);

/** Swaps a refresh token. Livoform replaces it every time: always keep the new one. */
export const refreshTokens = (refreshToken: string) => refreshLivoformTokens(client(), refreshToken);

/** GET /api/v2/me: { id, name, email, plan }. */
export const getAccount = (token: string) => getLivoformAccount(client(), token);

/** GET /api/v2/forms, newest change first, up to 200. */
export const listForms = (token: string) => listLivoformForms(client(), token);

/** Finished responses submitted after `since` (ISO), oldest first, up to `max`. */
export const listResponses = (token: string, formId: string, since: string | null, max = 1000) => listLivoformResponses(client(), token, formId, since, max);

/** The Livoform client with this deployment's settings, for the shared import. */
export const livoformClient = client;
