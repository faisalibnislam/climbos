// Sign-in with Google, in place of the password. Google only proves the address; the backend still decides who may enter,
// and the authenticator code still follows. The secret never leaves this server.
import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { site } from "./cloud";

const AUTH = "https://accounts.google.com/o/oauth2/v2/auth", TOKEN = "https://oauth2.googleapis.com/token";
const secure = process.env.NODE_ENV === "production";
/** Holds the state and PKCE verifier for the ten minutes a sign-in may take. */
export const COOKIE = { name: secure ? "__Host-climbos-google" : "climbos-google", options: { httpOnly: true, secure, sameSite: "lax" as const, path: "/", maxAge: 600 } };

export const googleOn = () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
const redirectUri = () => `${site()}/auth/google/callback`;
const b64url = (b: Buffer) => b.toString("base64url");

/** Only paths on this site, as on the sign-in page. */
export const safeNext = (next: unknown) => (typeof next === "string" && /^\/(app|connect)([/?]|$)/.test(next) ? next : "/app");

export function begin(next: string) {
  const state = b64url(randomBytes(24)), verifier = b64url(randomBytes(48));
  const url = new URL(AUTH);
  url.search = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!, redirect_uri: redirectUri(), response_type: "code", scope: "openid email",
    state, code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256", prompt: "select_account",
  }).toString();
  return { url: url.toString(), cookie: JSON.stringify({ state, verifier, next: safeNext(next) }) };
}

type Kept = { state: string; verifier: string; next: string };
export function kept(raw: string | undefined): Kept | null {
  try {
    const k = JSON.parse(raw ?? "") as Partial<Kept>;
    return typeof k.state === "string" && typeof k.verifier === "string" ? { state: k.state, verifier: k.verifier, next: safeNext(k.next) } : null;
  } catch { return null; }
}

/** Trades the code for Google's ID token and returns the address in it, if Google has checked it. */
export async function addressFor(code: string, verifier: string): Promise<string | null> {
  const r = await fetch(TOKEN, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(15_000),
    body: new URLSearchParams({ code, code_verifier: verifier, client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET!, redirect_uri: redirectUri(), grant_type: "authorization_code" }),
  }).catch(() => null);
  if (!r?.ok) return null;
  const idToken = ((await r.json().catch(() => ({}))) as { id_token?: unknown }).id_token;
  if (typeof idToken !== "string") return null;
  // It came straight from Google's token endpoint over TLS for this client, so its signature needs no second check (OpenID Connect Core 3.1.3.7).
  try {
    const c = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString()) as { iss?: string; aud?: string; exp?: number; email?: string; email_verified?: boolean };
    const fromGoogle = c.iss === "https://accounts.google.com" || c.iss === "accounts.google.com";
    if (!fromGoogle || c.aud !== process.env.GOOGLE_CLIENT_ID || !c.exp || c.exp * 1000 < Date.now() || c.email_verified !== true || typeof c.email !== "string") return null;
    return c.email;
  } catch { return null; }
}
