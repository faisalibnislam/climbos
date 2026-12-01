import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { googleDiscoverCustomers, META_ADS_SCOPES, metaAppSecretProof, metaAuthorizeUrl, metaDiscover, metaExchangeCode, metaLongLivedToken } from "@climbos/ads";
import { adminRoleOf, callAs, readable, sealFor } from "./admin";
import type { Answer, Caller, DesktopApiDeps } from "./types";

// One-click account connections in the Mac app (the web app's
// /api/connections/<provider>/start and /callback route handlers, moved into
// the engine). The same pattern as Google sign-in (../account/google-signin.ts):
// the engine listens on a loopback address, opens the provider's consent
// screen in the person's browser, takes the code on its callback, exchanges
// it with the client secret (which never reaches the window), seals the
// refresh token with the team's key and saves the connection as the person,
// so row-level security and the database's own checks still apply.
//
// The window starts a flow, then asks for its status until it ends:
//   POST /__climbos/connections/start   { provider, slug?, next? } → { flow }
//   POST /__climbos/connections/status  { flow } → { status, message?, next? }
//   POST /__climbos/connections/cancel  { flow }
//   POST /__climbos/connections/available → { set: [names] } (which provider clients this Mac has)
// lib/connect-account.ts wraps this for the pages' Connect buttons.
//
// OAuth clients: the provider's client id and secret come from this computer's
// environment, like the web app's (GOOGLE_CLIENT_ID/SECRET, MICROSOFT_CLIENT_ID/
// SECRET). The redirect address is http://127.0.0.1:<port>/callback, so the
// Google client must be a "Desktop app" client (any loopback port) and the
// Microsoft app must list http://localhost for its desktop platform.

type Fields = Record<string, unknown>;
type Tokens = { access_token?: string; refresh_token?: string; scope?: string; id_token?: string; error?: string };
type Env = Record<string, string | undefined>;

type Workspace = { id: string; slug: string; teamRole: string | null };

type Provider = {
  label: string;
  /** Who may connect it. */
  who: "editor" | "owner" | "staff";
  client: (env: Env) => { id: string; secret: string } | null;
  authorizeUrl: (client: { id: string }, redirectUri: string, state: string, challenge: string) => string;
  tokenUrl: string;
  /** Extra token request fields. */
  tokenExtra?: Record<string, string>;
  /** Saves the grant as the person; returns the label people see. */
  save: (ctx: { deps: DesktopApiDeps; caller: Caller; ws: Workspace | null; tokens: Required<Pick<Tokens, "access_token" | "refresh_token">> & Tokens; address: string }) => Promise<string>;
  /** Scopes that must all be granted (Google lets people untick one). */
  required?: string[];
  /** A provider whose code exchange isn't the standard one (no PKCE, no refresh token): does it all and saves. */
  custom?: (ctx: { deps: DesktopApiDeps; caller: Caller; ws: Workspace | null; client: { id: string; secret: string }; code: string; redirectUri: string; fetch: typeof fetch }) => Promise<string>;
};

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const MS_AUTH = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const MS_TOKEN = "https://login.microsoftonline.com/common/oauth2/v2.0/token";

// Scopes, as the web app asks for them (apps/web/src/lib/google.ts, lib/outreach-mailbox.ts).
const GOOGLE_ADS_SCOPES = ["https://www.googleapis.com/auth/adwords", "openid", "email"];
const WEEK = 7 * 86400_000;
const GOOGLE_SCOPES = ["https://www.googleapis.com/auth/webmasters.readonly", "https://www.googleapis.com/auth/analytics.readonly", "openid", "email"];
const GMAIL_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/gmail.modify"];
const OUTLOOK_SCOPES = ["openid", "email", "offline_access", "https://graph.microsoft.com/Mail.ReadWrite", "https://graph.microsoft.com/Mail.Send"];

const pair = (id?: string, secret?: string) => (id?.trim() && secret?.trim() ? { id: id.trim(), secret: secret.trim() } : null);
const googleClient = (env: Env) => pair(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);
const microsoftClient = (env: Env) => pair(env.MICROSOFT_CLIENT_ID, env.MICROSOFT_CLIENT_SECRET);

function googleUrl(scopes: string[]) {
  return (client: { id: string }, redirectUri: string, state: string, challenge: string) => {
    const u = new URL(GOOGLE_AUTH);
    u.search = new URLSearchParams({
      client_id: client.id,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopes.join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      access_type: "offline",
      // Always ask, so Google hands over a refresh token even on a second connect.
      prompt: "consent",
      include_granted_scopes: "true",
    }).toString();
    return u.toString();
  };
}

function microsoftUrl(scopes: string[]) {
  return (client: { id: string }, redirectUri: string, state: string, challenge: string) => {
    const u = new URL(MS_AUTH);
    u.search = new URLSearchParams({
      client_id: client.id,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopes.join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      response_mode: "query",
      prompt: "select_account",
    }).toString();
    return u.toString();
  };
}

/** The signed-in address from the ID token (display only: the token came straight from the provider). */
export function addressFromIdToken(idToken?: string): string | null {
  if (!idToken) return null;
  try {
    const claims = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8")) as { email?: string; preferred_username?: string };
    const v = (claims.email ?? claims.preferred_username ?? "").trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

function sealed(deps: DesktopApiDeps, value: string): string {
  const s = sealFor(deps, value);
  if (!s) throw new ConnectError("This Mac can't encrypt the connection yet. Restart climbOS and try again.");
  return s;
}

class ConnectError extends Error {}

async function googleLists(token: string, f: typeof fetch): Promise<{ sites: string[]; properties: { id: string; name: string }[] }> {
  const get = async (url: string) => {
    const r = await f(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
    return r.ok ? ((await r.json()) as Record<string, unknown>) : {};
  };
  const [sc, ga] = await Promise.all([
    get("https://www.googleapis.com/webmasters/v3/sites").catch((): Record<string, unknown> => ({})),
    get("https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200").catch((): Record<string, unknown> => ({})),
  ]);
  const sites = ((sc.siteEntry as { siteUrl?: string; permissionLevel?: string }[] | undefined) ?? [])
    .filter((s) => s.siteUrl && s.permissionLevel !== "siteUnverifiedUser")
    .map((s) => s.siteUrl!);
  const properties = ((ga.accountSummaries as { propertySummaries?: { property?: string; displayName?: string }[] }[] | undefined) ?? [])
    .flatMap((a) => a.propertySummaries ?? [])
    .filter((p) => p.property)
    .map((p) => ({ id: p.property!.replace(/^properties\//, ""), name: p.displayName ?? p.property! }));
  return { sites, properties };
}

const scopesOf = (t: Tokens) => (t.scope ?? "").split(/[\s+]+/).map((s) => decodeURIComponent(s)).filter(Boolean);

export const PROVIDERS: Record<string, Provider> = {
  // Measure: Search Console and Analytics (read-only).
  google: {
    label: "Google",
    who: "editor",
    client: googleClient,
    authorizeUrl: googleUrl(GOOGLE_SCOPES),
    tokenUrl: GOOGLE_TOKEN,
    save: async ({ deps, caller, ws, tokens, address }) => {
      const lists = await googleLists(tokens.access_token, deps.fetch ?? fetch);
      await callAs(deps, caller, "save_connection", {
        ws: ws!.id,
        provider_in: "google",
        external_id_in: address,
        label: address,
        scopes_in: scopesOf(tokens),
        secret: sealed(deps, tokens.refresh_token),
        settings_in: { searchConsoleSites: lists.sites, analyticsProperties: lists.properties },
      });
      return address;
    },
  },
  // Ads › Accounts: Google Ads (the web app's /api/connections/google-ads/*), Owner and Admins.
  "google-ads": {
    label: "Google Ads",
    who: "owner",
    client: (env) => (env.GOOGLE_ADS_DEVELOPER_TOKEN?.trim() ? googleClient(env) : null),
    authorizeUrl: googleUrl(GOOGLE_ADS_SCOPES),
    tokenUrl: GOOGLE_TOKEN,
    required: ["https://www.googleapis.com/auth/adwords"],
    save: async ({ deps, caller, ws, tokens, address }) => {
      let settings: Record<string, unknown>;
      try {
        const customers = await googleDiscoverCustomers({ fetch: (deps.fetch ?? fetch) as never, accessToken: tokens.access_token, developerToken: deps.env().GOOGLE_ADS_DEVELOPER_TOKEN?.trim() ?? "" });
        settings = { customers, discoveredAt: new Date().toISOString(), discoveryError: null };
      } catch (e) {
        settings = { customers: [], discoveredAt: new Date().toISOString(), discoveryError: readable(e, "Couldn't list the ad accounts.") };
      }
      await callAs(deps, caller, "save_connection", {
        ws: ws!.id,
        provider_in: "google_ads",
        external_id_in: address,
        label: address,
        scopes_in: scopesOf(tokens),
        secret: sealed(deps, JSON.stringify({ refresh_token: tokens.refresh_token })),
        settings_in: settings,
      });
      return address;
    },
  },
  // Ads › Accounts: Meta (Facebook Login for Business). Meta's exchange has no PKCE and gives a long-lived access
  // token instead of a refresh token. Meta only accepts redirect addresses listed in the app's settings: list
  // http://127.0.0.1 (Meta matches loopback addresses on any port while the app is in development; a live app needs
  // the exact address, see docs/mac-architecture-plan.md stage 5).
  "meta-ads": {
    label: "Meta",
    who: "owner",
    client: (env) => pair(env.META_APP_ID, env.META_APP_SECRET),
    authorizeUrl: (client, redirectUri, state) => metaAuthorizeUrl({ appId: client.id, redirectUri, state, configId: process.env.META_ADS_LOGIN_CONFIG_ID?.trim() || undefined }),
    tokenUrl: "",
    save: async () => "",
    custom: async ({ deps, caller, ws, client, code, redirectUri, fetch: f }) => {
      const adsFetch = f as never;
      let t = await metaExchangeCode({ fetch: adsFetch, appId: client.id, appSecret: client.secret, redirectUri, code });
      // A token from a code is normally long-lived already; swap it if not.
      if (t.expiresAt && t.expiresAt.getTime() - Date.now() < WEEK) t = await metaLongLivedToken({ fetch: adsFetch, appId: client.id, appSecret: client.secret, accessToken: t.accessToken });
      const tokens = { access_token: t.accessToken, expires_at: t.expiresAt?.toISOString() ?? null };
      const found = await metaDiscover({ fetch: adsFetch, accessToken: t.accessToken, appSecretProof: await metaAppSecretProof(t.accessToken, client.secret) });
      if (!found.user.id) throw new ConnectError("Meta didn't say who signed in. Try again.");
      await callAs(deps, caller, "save_connection", {
        ws: ws!.id,
        provider_in: "meta_ads",
        external_id_in: found.user.id,
        label: found.user.name,
        scopes_in: deps.env().META_ADS_LOGIN_CONFIG_ID?.trim() ? [] : META_ADS_SCOPES,
        secret: sealed(deps, JSON.stringify(tokens)),
        settings_in: { adAccounts: found.adAccounts, pages: found.pages, tokenExpiresAt: tokens.expires_at, discoveredAt: new Date().toISOString(), discoveryError: null },
      });
      return found.user.name;
    },
  },
  // Outreach › Mailboxes: send from the owner's own Gmail or Outlook.
  gmail: {
    label: "Gmail",
    who: "owner",
    client: googleClient,
    authorizeUrl: googleUrl(GMAIL_SCOPES),
    tokenUrl: GOOGLE_TOKEN,
    required: ["https://www.googleapis.com/auth/gmail.modify"],
    save: async ({ deps, caller, ws, tokens, address }) => {
      await callAs(deps, caller, "save_outreach_mailbox", { ws: ws!.id, provider_in: "gmail", address_in: address, scopes_in: scopesOf(tokens), secret: sealed(deps, tokens.refresh_token) });
      return address;
    },
  },
  outlook: {
    label: "Outlook",
    who: "owner",
    client: microsoftClient,
    authorizeUrl: microsoftUrl(OUTLOOK_SCOPES),
    tokenUrl: MS_TOKEN,
    tokenExtra: { scope: OUTLOOK_SCOPES.join(" ") },
    required: ["mail.readwrite", "mail.send"],
    save: async ({ deps, caller, ws, tokens, address }) => {
      await callAs(deps, caller, "save_outreach_mailbox", { ws: ws!.id, provider_in: "outlook", address_in: address, scopes_in: scopesOf(tokens), secret: sealed(deps, tokens.refresh_token) });
      return address;
    },
  },
  // Admin › Outreach engine: seed mailboxes for warm-up, placement tests and DMARC reports.
  "seed-gmail": {
    label: "Gmail",
    who: "staff",
    client: googleClient,
    authorizeUrl: googleUrl(GMAIL_SCOPES),
    tokenUrl: GOOGLE_TOKEN,
    required: ["https://www.googleapis.com/auth/gmail.modify"],
    save: async ({ deps, caller, tokens, address }) => {
      await callAs(deps, caller, "admin_save_seed_mailbox", { provider_in: "gmail", address_in: address, purposes_in: ["placement"], auth_in: "oauth", secret_in: sealed(deps, tokens.refresh_token), scopes_in: scopesOf(tokens) });
      return address;
    },
  },
  "seed-outlook": {
    label: "Outlook",
    who: "staff",
    client: microsoftClient,
    authorizeUrl: microsoftUrl(OUTLOOK_SCOPES),
    tokenUrl: MS_TOKEN,
    tokenExtra: { scope: OUTLOOK_SCOPES.join(" ") },
    required: ["mail.readwrite", "mail.send"],
    save: async ({ deps, caller, tokens, address }) => {
      await callAs(deps, caller, "admin_save_seed_mailbox", { provider_in: "outlook", address_in: address, purposes_in: ["placement"], auth_in: "oauth", secret_in: sealed(deps, tokens.refresh_token), scopes_in: scopesOf(tokens) });
      return address;
    },
  },
};

/** Connections the web app has that the Mac app doesn't run yet (the window shows "isn't available in the Mac app yet"). */
export const NOT_YET = ["shopify", "stripe", "woocommerce", "livoform", "bluesky", "social"];

/** Settings the web app's "is this connection set up?" checks read (lib/outreach-mailbox, lib/google, ads, commerce, social). */
export const CLIENT_NAMES = [
  "CONNECTIONS_KEY", "APP_URL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_ADS_DEVELOPER_TOKEN", "MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET",
  "META_APP_ID", "META_APP_SECRET", "META_ADS_LOGIN_CONFIG_ID", "THREADS_APP_ID", "THREADS_APP_SECRET", "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET",
  "X_CLIENT_ID", "X_CLIENT_SECRET", "SHOPIFY_API_KEY", "SHOPIFY_API_SECRET", "STRIPE_CLIENT_ID", "STRIPE_SECRET_KEY", "LIVOFORM_CLIENT_ID", "LIVOFORM_URL", "BLUESKY_OAUTH_PRIVATE_KEY",
];

type Flow = {
  id: string;
  owner: string;
  provider: string;
  status: "waiting" | "done" | "failed" | "cancelled";
  message?: string;
  next: string | null;
  server: Server | null;
  timer: NodeJS.Timeout | null;
};

const WAIT_MS = 5 * 60_000;
const flows = new Map<string, Flow>();

function finish(flow: Flow, status: Flow["status"], message?: string) {
  if (flow.status !== "waiting") return;
  flow.status = status;
  flow.message = message;
  if (flow.timer) clearTimeout(flow.timer);
  flow.server?.close();
  flow.server = null;
  // Kept a while for the window's last status call.
  setTimeout(() => flows.delete(flow.id), 10 * 60_000).unref();
}

const page = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:15px -apple-system,system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;color:#1c1c1a}main{max-width:28rem;text-align:center}</style><main><h1 style="font-size:20px">${title}</h1><p>${body}</p></main>`;

async function workspaceFor(deps: DesktopApiDeps, caller: Caller, slug: string): Promise<Workspace | null> {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const r = await deps.pg.as("authenticated", caller.claims, (tx) =>
    tx.query<{ id: string; slug: string; team_role: string | null }>("select w.id, w.slug, public.team_role() as team_role from public.workspaces w where w.slug = $1", [slug]),
  );
  const row = r.rows[0];
  return row ? { id: row.id, slug: row.slug, teamRole: row.team_role } : null;
}

/** POST /__climbos/connections/…; null when the path isn't one of these. */
export async function connectionsApi(method: string, path: string, body: unknown, caller: Caller, deps: DesktopApiDeps): Promise<Answer | null> {
  if (method !== "POST" || !path.startsWith("/__climbos/connections/")) return null;
  const b = (body ?? {}) as Fields;
  const action = path.slice("/__climbos/connections/".length);
  const me = caller.claims.sub ?? "";

  if (action === "status" || action === "cancel") {
    const flow = flows.get(String(b.flow ?? ""));
    if (!flow || flow.owner !== me) return { status: 404, body: { message: "That connection attempt has ended. Try again." } };
    if (action === "cancel") finish(flow, "cancelled");
    return { status: 200, body: { status: flow.status, message: flow.message ?? null, next: flow.next } };
  }
  // Which provider clients this Mac has, by name only (never a value), so Connect buttons show for anyone signed in.
  if (action === "available") {
    const env = deps.env();
    return { status: 200, body: { set: CLIENT_NAMES.filter((n) => Boolean(env[n]?.trim())) } };
  }
  if (action !== "start") return null;

  const id = String(b.provider ?? "");
  if (NOT_YET.includes(id)) return { status: 501, body: { message: "Connecting this account isn't available in the Mac app yet." } };
  const provider = PROVIDERS[id];
  if (!provider) return { status: 404, body: { message: "Unknown account type." } };
  const client = provider.client(deps.env());
  if (!client) return { status: 409, body: { message: `Connecting ${provider.label} isn't available yet.` } };

  let ws: Workspace | null = null;
  if (provider.who === "staff") {
    if (!(await adminRoleOf(deps, caller))) return { status: 403, body: { message: "Only an Owner or Admin can do this." } };
  } else {
    ws = await workspaceFor(deps, caller, String(b.slug ?? ""));
    if (!ws) return { status: 404, body: { message: "Workspace not found." } };
    const owner = ws.teamRole === "owner" || ws.teamRole === "admin";
    if (provider.who === "owner" && !owner) return { status: 403, body: { message: "Only the Owner or an Admin can connect a mailbox." } };
    if (!ws.teamRole) return { status: 403, body: { message: "You're not on this team." } };
  }
  // Where to come back to: only a page of this workspace (or the Admin area for staff connections).
  const rawNext = String(b.next ?? "");
  const next = ws
    ? rawNext.startsWith(`/app/${ws.slug}/`) && /^\/app\/[a-z0-9-]+\/[a-zA-Z0-9/_-]{1,200}$/.test(rawNext) ? rawNext : null
    : /^\/admin\/[a-z0-9/_-]{0,100}$/.test(rawNext) ? rawNext : null;

  const state = randomBytes(16).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const flow: Flow = { id: randomUUID(), owner: me, provider: id, status: "waiting", next, server: null, timer: null };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    const answer = (status: number, title: string, text: string) => res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(page(title, text));
    if (url.searchParams.get("state") !== state) return answer(400, "That link has expired", "Go back to climbOS and press Connect again.");
    const code = url.searchParams.get("code");
    if (!code) {
      finish(flow, "cancelled", "Connecting was cancelled.");
      return answer(200, "Cancelled", "Nothing was connected. You can close this tab.");
    }
    void (async () => {
      try {
        const label = await complete(provider, client, code, redirectUri, verifier, { deps, caller, ws });
        finish(flow, "done", `Connected ${label}.`);
        answer(200, `${provider.label} is connected`, "You can close this tab and go back to climbOS.");
      } catch (e) {
        const message = e instanceof ConnectError ? e.message : readable(e, `We couldn't connect ${provider.label}. Try again.`);
        if (!(e instanceof ConnectError)) process.stderr.write(`[connections] ${id} failed: ${e instanceof Error ? e.message : String(e)}\n`);
        finish(flow, "failed", message);
        answer(200, "Not connected", `${message} You can close this tab.`);
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  flow.server = server;
  flow.timer = setTimeout(() => finish(flow, "failed", "Connecting took too long. Try again."), WAIT_MS);
  flow.timer.unref();
  flows.set(flow.id, flow);
  deps.openUrl(provider.authorizeUrl(client, redirectUri, state, challenge));
  return { status: 200, body: { flow: flow.id } };
}

async function complete(
  provider: Provider,
  client: { id: string; secret: string },
  code: string,
  redirectUri: string,
  verifier: string,
  ctx: { deps: DesktopApiDeps; caller: Caller; ws: Workspace | null },
): Promise<string> {
  const f = ctx.deps.fetch ?? fetch;
  if (provider.custom) return provider.custom({ ...ctx, client, code, redirectUri, fetch: f });
  const res = await f(provider.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: client.id, client_secret: client.secret, code_verifier: verifier, ...provider.tokenExtra }),
    signal: AbortSignal.timeout(15_000),
  });
  const t = (await res.json().catch(() => ({}))) as Tokens;
  if (!res.ok || !t.access_token) throw new ConnectError(`${provider.label} didn't accept the sign-in. Try again.`);
  if (!t.refresh_token) throw new ConnectError(`${provider.label} didn't give climbOS lasting access. Remove climbOS from your account's connected apps, then connect again.`);
  if (provider.required) {
    const granted = scopesOf(t).map((s) => s.toLowerCase().replace("https://graph.microsoft.com/", ""));
    if (!provider.required.every((s) => granted.includes(s.toLowerCase()))) throw new ConnectError("Allow every permission on the consent screen, then connect again.");
  }
  const address = addressFromIdToken(t.id_token);
  if (!address) throw new ConnectError(`${provider.label} didn't say which account you signed in with. Try again.`);
  return provider.save({ ...ctx, tokens: { ...t, access_token: t.access_token, refresh_token: t.refresh_token }, address });
}

/** For tests: forget every flow (closing their listeners). */
export function resetFlows(): void {
  for (const f of flows.values()) finish(f, "cancelled");
  flows.clear();
}
