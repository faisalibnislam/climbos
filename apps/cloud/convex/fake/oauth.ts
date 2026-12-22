// Pretend sign-in at Google and Meta: trading a code, renewing, and ending climbOS's access.
import { b64url } from "../lib";
import { META_POSTS, SCOPES } from "../providers";

/** Every token a provider was told to end, in order. */
export const revoked: string[] = [];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const part = (o: object) => b64url(new TextEncoder().encode(JSON.stringify(o)));
const bearer = (init: RequestInit) => new Headers(init.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";

function google(path: string, form: URLSearchParams): Response | null {
  if (path === "/revoke") {
    const token = form.get("token") ?? "";
    if (token === "fake-down") return json({ error: "temporarily_unavailable" }, 503);
    revoked.push(token);
    return json({});
  }
  if (path !== "/token") return null;
  if (form.get("grant_type") === "refresh_token") return form.get("refresh_token") === "fake-dead" ? json({ error: "invalid_grant" }, 400) : json({ access_token: "fake-access-2", expires_in: 3600, token_type: "Bearer" });
  const code = form.get("code") ?? "", now = Math.floor(Date.now() / 1000);
  if (!["fake-code", "fake-noscope", "fake-norefresh"].includes(code)) return json({ error: "invalid_grant" }, 400);
  // The trade doesn't say which permissions were asked for, so both kinds are granted, or neither.
  const scope = code === "fake-noscope" ? ["openid", "email"] : [...new Set([...SCOPES.gmail, ...SCOPES.googleAds])];
  return json({
    access_token: "fake-access-1", ...(code === "fake-norefresh" ? {} : { refresh_token: "fake-refresh-1" }), expires_in: 3600, token_type: "Bearer", scope: scope.join(" "),
    id_token: [part({ alg: "none" }), part({ iss: "https://accounts.google.com", aud: form.get("client_id") ?? "", sub: "fake-sub", email: "owner@example.test", email_verified: true, iat: now, exp: now + 3600 }), "fake"].join("."),
  });
}

function meta(path: string, url: URL, init: RequestInit): Response | null {
  const q = url.searchParams, token = bearer(init);
  if (path === "/oauth/access_token") {
    const given = q.get("fb_exchange_token");
    if (given) return json({ access_token: given.includes("declined") ? "fake-meta-declined" : "fake-meta-long", token_type: "bearer", expires_in: 5_184_000 });
    const code = q.get("code");
    if (code !== "fake-code" && code !== "fake-declined") return json({ error: { type: "OAuthException", code: 100 } }, 400);
    return json({ access_token: code === "fake-declined" ? "fake-meta-declined" : "fake-meta-short", token_type: "bearer", expires_in: 3600 });
  }
  if (path !== "/me" && path !== "/me/permissions") return null;
  if (!token) return json({ error: { type: "OAuthException", code: 190 } }, 401);
  if (path === "/me") return json({ id: "1000000001", name: "Olive Owner" });
  if (init.method !== "DELETE") return json({ data: [...SCOPES.meta, ...META_POSTS].map((permission) => ({ permission, status: token.includes("declined") ? "declined" : "granted" })) });
  if (token === "fake-down") return json({ error: { type: "OAuthException", code: 2 } }, 503);
  revoked.push(token);
  return json({ success: true });
}

export function answer(url: URL, init: RequestInit): Response | null {
  if (url.hostname === "oauth2.googleapis.com") return google(url.pathname, new URLSearchParams(String(init.body ?? "")));
  if (url.hostname === "graph.facebook.com") return meta(url.pathname.replace(/^\/v[\d.]+/, ""), url, init);
  return null;
}
