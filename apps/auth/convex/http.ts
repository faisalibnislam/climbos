import { httpRouter } from "convex/server";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { internal } from "./_generated/api";
import { httpAction, type ActionCtx } from "./_generated/server";
import { EMAIL, normEmail, open, randomToken, seal, sha256 } from "./lib";

// HTTP routes for the climbOS Mac app's Google sign-in (README.md).
//
// Sign-in: the Mac opens GET /google/start in the browser with its loopback
// port, a state and a PKCE challenge; Google sends the person back to
// /google/callback, which verifies the Google ID token and sends the browser
// to the Mac's loopback address with a one-time ticket. The Mac posts the
// ticket and its PKCE verifier to /session/redeem and gets a session token,
// the person's role, and the team's join bundle; or "not_invited".
//
// Everything else takes the session token as "Authorization: Bearer".

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

const env = (k: string) => {
  const val = process.env[k];
  if (!val) throw new Error(`${k} isn't set`);
  return val;
};
const callbackUrl = () => `${env("CONVEX_SITE_URL")}/google/callback`;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

function page(title: string, text: string, status = 200) {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><body style="font:15px -apple-system,system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#111"><h1 style="font-size:20px">${esc(title)}</h1><p>${esc(text)}</p>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

async function body<T>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

/** The signed-in person behind the request's bearer token, or null. */
async function actor(ctx: ActionCtx, req: Request) {
  const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  const tokenHash = await sha256(token);
  const who = await ctx.runQuery(internal.people.whoIs, { tokenHash });
  if (who) await ctx.runMutation(internal.people.touch, { tokenHash });
  return who ? { ...who, tokenHash } : null;
}

const http = httpRouter();

http.route({
  path: "/google/start",
  method: "GET",
  handler: httpAction(async (ctx, req) => {
    const u = new URL(req.url);
    const port = Number(u.searchParams.get("port"));
    const macState = u.searchParams.get("state") ?? "";
    const challenge = u.searchParams.get("challenge") ?? "";
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[\w-]{16,128}$/.test(macState) || !/^[\w-]{43}$/.test(challenge)) {
      return page("Sign-in couldn't start", "Open climbOS and choose Sign in with Google again.", 400);
    }
    const nonce = randomToken(24);
    await ctx.runMutation(internal.people.createLogin, { nonce, macState, port, challenge });
    const google = new URL(GOOGLE_AUTH);
    google.search = new URLSearchParams({
      client_id: env("GOOGLE_CLIENT_ID"),
      redirect_uri: callbackUrl(),
      response_type: "code",
      scope: "openid email profile",
      state: nonce,
      prompt: "select_account",
    }).toString();
    return Response.redirect(google.toString(), 302);
  }),
});

http.route({
  path: "/google/callback",
  method: "GET",
  handler: httpAction(async (ctx, req) => {
    const u = new URL(req.url);
    const login = await ctx.runMutation(internal.people.takeLogin, { nonce: u.searchParams.get("state") ?? "" });
    if (!login) return page("This sign-in has expired", "Go back to climbOS and choose Sign in with Google again.", 400);
    const back = (params: Record<string, string>) => {
      const mac = new URL(`http://127.0.0.1:${login.port}/climbos/google`);
      mac.search = new URLSearchParams({ state: login.macState, ...params }).toString();
      return Response.redirect(mac.toString(), 302);
    };
    const code = u.searchParams.get("code");
    if (!code) return back({ error: u.searchParams.get("error") === "access_denied" ? "cancelled" : "google" });

    const tokenRes = await fetch(GOOGLE_TOKEN, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"), redirect_uri: callbackUrl(), grant_type: "authorization_code" }),
    });
    const tokens = (await tokenRes.json().catch(() => null)) as { id_token?: string; error?: string; error_description?: string } | null;
    if (!tokenRes.ok || !tokens?.id_token) {
      // Google's error code only (e.g. invalid_client = wrong client id or secret); never the request or the secret.
      console.error(`Google token exchange failed: ${tokenRes.status} ${tokens?.error ?? "no body"}${tokens?.error_description ? ` (${tokens.error_description})` : ""}`);
      return back({ error: "google" });
    }
    let claims: { sub?: string; email?: string; email_verified?: boolean; name?: string };
    try {
      ({ payload: claims } = await jwtVerify(tokens.id_token, GOOGLE_JWKS, { issuer: ["https://accounts.google.com", "accounts.google.com"], audience: env("GOOGLE_CLIENT_ID") }));
    } catch (e) {
      console.error(`Google ID token rejected: ${e instanceof Error ? e.message : String(e)}`);
      return back({ error: "google" });
    }
    if (!claims.sub || !claims.email || claims.email_verified !== true) return back({ error: "unverified" });

    const ticket = randomToken(32);
    await ctx.runMutation(internal.people.createTicket, {
      ticketHash: await sha256(ticket),
      challenge: login.challenge,
      email: normEmail(claims.email),
      sub: claims.sub,
      ...(claims.name ? { name: claims.name } : {}),
    });
    return back({ ticket });
  }),
});

http.route({
  path: "/session/redeem",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const b = await body<{ ticket?: string; verifier?: string; deviceId?: string; deviceName?: string }>(req);
    if (!b?.ticket || !b.verifier || !b.deviceId) return json(400, { error: "ticket, verifier and deviceId are needed" });
    const token = randomToken(32);
    const r = await ctx.runMutation(internal.people.redeem, {
      ticketHash: await sha256(b.ticket),
      challenge: await sha256(b.verifier),
      tokenHash: await sha256(token),
      deviceId: b.deviceId.slice(0, 64),
      deviceName: (b.deviceName ?? "Mac").slice(0, 120),
    });
    if (r.status !== "ok") return json(r.status === "expired" ? 400 : 403, r);
    const team = r.sealedTeam ? JSON.parse(await open(r.sealedTeam)) : null;
    return json(200, { status: "ok", session: token, email: r.email, name: r.name, role: r.role, team });
  }),
});

http.route({
  path: "/session/check",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const who = await actor(ctx, req);
    if (!who) return json(401, { status: "signed_out" });
    return json(200, { status: "ok", email: who.email, role: who.role, name: who.name });
  }),
});

http.route({
  path: "/session/signout",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const who = await actor(ctx, req);
    if (who) await ctx.runMutation(internal.people.signOut, { tokenHash: who.tokenHash });
    return json(200, { ok: true });
  }),
});

http.route({
  path: "/people",
  method: "GET",
  handler: httpAction(async (ctx, req) => {
    const who = await actor(ctx, req);
    if (!who) return json(401, { error: "Sign in first." });
    return json(200, { people: await ctx.runQuery(internal.people.list, {}) });
  }),
});

const change = (fn: "invite" | "setRole" | "remove") =>
  httpAction(async (ctx, req) => {
    const who = await actor(ctx, req);
    if (!who) return json(401, { error: "Sign in first." });
    const b = await body<{ email?: string; role?: string }>(req);
    const email = normEmail(b?.email ?? "");
    if (!EMAIL.test(email)) return json(400, { error: "Enter an email address." });
    const actorArgs = { actorEmail: who.email, actorRole: who.role };
    if (fn === "remove") {
      const r = await ctx.runMutation(internal.people.remove, { ...actorArgs, email });
      return json("error" in r ? 400 : 200, r);
    }
    if (b?.role !== "admin" && b?.role !== "member") return json(400, { error: "The role is Admin or Member." });
    const r = await ctx.runMutation(fn === "invite" ? internal.people.invite : internal.people.setRole, { ...actorArgs, email, role: b.role });
    return json("error" in r ? 400 : 200, r);
  });

http.route({ path: "/people/invite", method: "POST", handler: change("invite") });

/** POST /people/transfer {email}: the Owner hands the team over; they become an Admin. */
http.route({
  path: "/people/transfer",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const who = await actor(ctx, req);
    if (!who) return json(401, { error: "Sign in first." });
    const b = await body<{ email?: string }>(req);
    const email = normEmail(b?.email ?? "");
    if (!EMAIL.test(email)) return json(400, { error: "Enter an email address." });
    const r = await ctx.runMutation(internal.people.transferOwner, { actorEmail: who.email, email });
    return json("error" in r ? 400 : 200, r);
  }),
});
http.route({ path: "/people/role", method: "POST", handler: change("setRole") });
http.route({ path: "/people/remove", method: "POST", handler: change("remove") });

http.route({
  path: "/team",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const who = await actor(ctx, req);
    if (!who) return json(401, { error: "Sign in first." });
    const b = await body<{ teamId?: string; teamKey?: string; connectionsKey?: string; unsubscribeSecret?: string; relayUrl?: string; keyEpoch?: number; previousKeys?: string[] }>(req);
    if (!b?.teamId || !b.teamKey || !b.connectionsKey || !b.unsubscribeSecret) return json(400, { error: "The team bundle is incomplete." });
    // keyEpoch and previousKeys (climbOS 1.5.11): the team key changes when someone is removed; a Mac that missed it
    // gets the new key, and the earlier ones that still open older changes, at its next sign-in.
    const keyEpoch = Number.isInteger(b.keyEpoch) && b.keyEpoch! > 0 ? b.keyEpoch! : 0;
    const previousKeys = Array.isArray(b.previousKeys) ? b.previousKeys.filter((k) => typeof k === "string" && k.length <= 64).slice(0, 64) : [];
    const bundle = await seal(
      JSON.stringify({
        teamId: b.teamId,
        teamKey: b.teamKey,
        connectionsKey: b.connectionsKey,
        unsubscribeSecret: b.unsubscribeSecret,
        ...(b.relayUrl ? { relayUrl: b.relayUrl } : {}),
        ...(keyEpoch ? { keyEpoch, previousKeys } : {}),
      }),
    );
    const r = await ctx.runMutation(internal.people.putTeam, { actorEmail: who.email, actorRole: who.role, teamId: b.teamId, bundle, keyEpoch });
    return json("error" in r ? 400 : 200, r);
  }),
});

export default http;
