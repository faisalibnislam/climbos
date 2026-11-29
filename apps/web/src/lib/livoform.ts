import "server-only";
import { createHash, randomBytes } from "node:crypto";

// Livoform (forms and surveys) over OAuth. Everything Livoform-specific is
// in this one file; callers get LivoformResponse objects.
//
// checked 2026-11-29 against Livoform's own source (livoform/convex/oauth.ts,
// convex/apiV2.ts, convex/model/responseJson.ts, src/lib/mcp/oauthMeta.ts) and
// its public docs at https://livoform.com/api-docs:
// - Livoform is an OAuth 2.1 server for public clients only: no client
//   secret, PKCE with S256 always. An app is known either by a Client ID
//   Metadata Document (its client_id is the https address of a JSON file
//   about it; climbOS serves one at /api/connections/livoform/client) or by a
//   client_id from dynamic registration (POST /oauth/register), which is what
//   LIVOFORM_CLIENT_ID is for (local development, where the app isn't on https).
// - Authorize at /oauth/authorize, swap the code at /oauth/token (form or JSON
//   body). Access tokens last an hour; refresh tokens 30 days and are replaced
//   on every use, and using an old one again revokes the grant.
// - The API is /api/v2 with the token as a Bearer header; GET /api/v2/me says
//   whose account it is (the token response doesn't).

export const LIVOFORM_SCOPES = ["forms:read", "responses:read"]; // space-separated in `scope`

/** Livoform's site, which is both its OAuth server and its API host. */
export function livoformBase(): string {
  return (process.env.LIVOFORM_URL?.trim() || "https://livoform.com").replace(/\/+$/, "");
}

/** The audience climbOS asks tokens for (RFC 8707); Livoform accepts /api/v2. */
function resource(): string {
  return `${livoformBase()}/api/v2`;
}

function appUrl(): string | null {
  const u = process.env.APP_URL?.trim();
  return u ? u.replace(/\/+$/, "") : null;
}

/** Livoform only fetches metadata documents over public https. */
function publicHttps(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !/^(localhost|127\.0\.0\.1|\[::1\])$|\.local$|\.internal$/i.test(u.hostname);
  } catch {
    return false;
  }
}

/** The address of climbOS's Client ID Metadata Document, when APP_URL is public https. */
export function metadataDocumentUrl(): string | null {
  const app = appUrl();
  return app && publicHttps(app) ? `${app}/api/connections/livoform/client` : null;
}

/** LIVOFORM_CLIENT_ID (a registered client) when set, else the metadata document's address. */
export function livoformClientId(): string | null {
  return process.env.LIVOFORM_CLIENT_ID?.trim() || metadataDocumentUrl();
}

/** Where Livoform sends people back. Must match what the client registered exactly. */
export function livoformRedirectUri(origin: string): string {
  return `${appUrl() ?? origin.replace(/\/+$/, "")}/api/connections/livoform/callback`;
}

/** True when there's a client id and the token-sealing key is configured. */
export function livoformConfigured(): boolean {
  return Boolean(livoformClientId() && process.env.CONNECTIONS_KEY);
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
  u.searchParams.set("resource", resource());
  return u.toString();
}

/** Livoform adds `iss` to the redirect (RFC 9207); when present it must be Livoform. */
export function issuerOk(iss: string | null): boolean {
  return iss === null || iss.replace(/\/+$/, "") === livoformBase();
}

export type LivoformTokens = { access_token: string; token_type?: string; refresh_token?: string; expires_in?: number; scope?: string };

async function tokenRequest(body: Record<string, string>): Promise<LivoformTokens> {
  const res = await fetch(`${livoformBase()}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(body),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    // { error, error_description }: invalid_grant (spent, expired or revoked) means connect again.
    let code = "";
    try {
      code = String(((await res.json()) as { error?: unknown }).error ?? "");
    } catch {
      /* not JSON */
    }
    throw new Error(`Livoform token request failed (${res.status}${code ? ` ${code.slice(0, 40)}` : ""}).`);
  }
  const t = (await res.json()) as LivoformTokens;
  if (!t.access_token) throw new Error("Livoform didn't return an access token.");
  return t;
}

export function exchangeCode(code: string, redirectUri: string, codeVerifier: string) {
  const clientId = livoformClientId();
  if (!clientId) throw new Error("Livoform isn't set up.");
  return tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: clientId, code_verifier: codeVerifier, resource: resource() });
}

/** Swaps a refresh token. Livoform replaces it every time: always keep the new one. */
export function refreshTokens(refreshToken: string) {
  const clientId = livoformClientId();
  if (!clientId) throw new Error("Livoform isn't set up.");
  return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId, resource: resource() });
}

async function api<T>(token: string, path: string): Promise<T> {
  const res = await fetch(`${livoformBase()}/api/v2${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  // Errors are { error: { status, message } }: 401 bad or expired token, 403
  // missing scope, 404 not found, 429 over the per-minute limit.
  if (!res.ok) throw new Error(`Livoform request failed (${res.status}).`);
  return res.json() as Promise<T>;
}

export type LivoformAccount = { id: string; name: string | null; email: string | null };

/** GET /api/v2/me: { id, name, email, plan }. */
export async function getAccount(token: string): Promise<LivoformAccount | null> {
  const me = await api<Record<string, unknown>>(token, "/me");
  if (typeof me?.id !== "string" || !me.id) return null;
  return { id: me.id, name: typeof me.name === "string" ? me.name : null, email: typeof me.email === "string" ? me.email : null };
}

export type LivoformForm = { id: string; title: string };

/** GET /api/v2/forms: { data: [{ id, title, status, responses, ... }] }, newest change first, up to 200. */
export async function listForms(token: string): Promise<LivoformForm[]> {
  const body = await api<{ data?: unknown[] }>(token, "/forms");
  return (body?.data ?? []).flatMap((r) => {
    const o = r as Record<string, unknown>;
    return typeof o?.id === "string" ? [{ id: o.id, title: typeof o.title === "string" && o.title ? o.title : "Untitled form" }] : [];
  });
}

/** One form response, reduced to what climbOS keeps. */
export type LivoformResponse = {
  id: string;
  formId: string;
  formTitle: string | null;
  submittedAt: string;
  email: string | null;
  name: string | null;
  /** True only when the respondent said yes to a marketing consent question. */
  consent: boolean;
  /** The free-text answers joined, for themes and sentiment. */
  text: string | null;
  /** A rating answer converted to 1–5 stars, if there was one. */
  rating: number | null;
};

/** A question as GET /api/v2/forms/{id} lists it, by id. */
export type LivoformQuestion = { type: string | null; title: string | null; key: string | null };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/**
 * Livoform has no consent question type, so consent is a yes-no question
 * whose key or wording is about marketing consent, answered "Yes". Anything
 * else counts as no consent.
 */
const CONSENT = /consent|marketing|newsletter|subscribe|opt.?in|e-?mail (you|me)|send (you|me)|keep (you|me) (posted|updated)|\b(news|offers|promotions)\b/i;

const answerText = (v: unknown): string | null =>
  typeof v === "string" ? v : Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]).join(", ") : null;

/**
 * Turns one response from GET /api/v2/forms/{id}/responses into a
 * LivoformResponse, or null when it can't be read or isn't finished. Shape:
 * { id, formId, submittedAt, complete, respondent: { name, email, phone,
 * company }, answers: [{ questionId, key, question, value }] } where value is a
 * string, a list of strings (multi-choice) or null. Answers carry no type, so
 * `questions` (from the form) supplies it.
 */
export function normaliseResponse(raw: unknown, questions: Map<string, LivoformQuestion> = new Map(), formTitle: string | null = null): LivoformResponse | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" && r.id ? r.id : null;
  const formId = typeof r.formId === "string" && r.formId ? r.formId : null;
  const submitted = typeof r.submittedAt === "string" ? new Date(r.submittedAt) : null;
  if (!id || !formId || !submitted || Number.isNaN(submitted.getTime())) return null;
  // Partial responses (someone stopped part way) never gave consent or feedback.
  if (r.complete === false) return null;
  const who = (r.respondent && typeof r.respondent === "object" ? r.respondent : {}) as Record<string, unknown>;
  const answers = Array.isArray(r.answers) ? (r.answers as Record<string, unknown>[]) : [];

  let email = typeof who.email === "string" && EMAIL.test(who.email.trim()) ? who.email.trim().toLowerCase() : null;
  let name = typeof who.name === "string" && who.name.trim() ? who.name.trim().slice(0, 200) : null;
  let consent = false;
  let rating: number | null = null;
  const texts: string[] = [];
  for (const a of answers) {
    if (!a || typeof a !== "object") continue;
    const q = typeof a.questionId === "string" ? questions.get(a.questionId) : undefined;
    const type = q?.type ?? "";
    const v = answerText(a.value)?.trim() ?? "";
    if (!v) continue;
    if (type === "email") {
      if (!email && EMAIL.test(v)) email = v.toLowerCase();
    } else if (type === "name") {
      if (!name) name = v.slice(0, 200);
    } else if (type === "yes-no") {
      const label = `${typeof a.key === "string" ? a.key : (q?.key ?? "")} ${typeof a.question === "string" ? a.question : (q?.title ?? "")}`;
      if (CONSENT.test(label) && v === "Yes") consent = true;
    } else if (type === "short-text" || type === "long-text") {
      texts.push(v);
    } else if ((type === "rating" || type === "scale") && rating === null) {
      // verify: GET /api/v2/forms/{id} doesn't return scaleMin/scaleMax, so the
      // range is inferred: ratings are 1–5 by default (up to 10), scales 1–5 by
      // default and 0–10 for NPS. Anything above 5 is read as out of 10.
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) rating = Math.round(Math.min(n / (n > 5 ? 10 : 5), 1) * 5 * 10) / 10;
    }
  }
  const text = texts.join("\n\n").slice(0, 10_000) || null;
  return { id, formId, formTitle, submittedAt: submitted.toISOString(), email, name, consent, text, rating };
}

/** GET /api/v2/forms/{id}: the title and its questions' types. */
async function formQuestions(token: string, formId: string): Promise<{ title: string | null; questions: Map<string, LivoformQuestion> }> {
  const form = await api<{ title?: unknown; questions?: unknown[] }>(token, `/forms/${encodeURIComponent(formId)}`);
  const questions = new Map<string, LivoformQuestion>();
  for (const q of form?.questions ?? []) {
    const o = q as Record<string, unknown>;
    if (typeof o?.id !== "string") continue;
    questions.set(o.id, {
      type: typeof o.type === "string" ? o.type : null,
      title: typeof o.title === "string" ? o.title : null,
      key: typeof o.key === "string" ? o.key : null,
    });
  }
  return { title: typeof form?.title === "string" ? form.title : null, questions };
}

/**
 * Finished responses submitted after `since` (ISO), oldest first, up to `max`.
 * GET /api/v2/forms/{id}/responses?limit=1..100&since=<ISO>&cursor=<next>
 * answers { data, next } newest first; `since` includes that moment, so it's
 * filtered again here.
 */
export async function listResponses(token: string, formId: string, since: string | null, max = 1000): Promise<LivoformResponse[]> {
  const { title, questions } = await formQuestions(token, formId);
  const after = since ? Date.parse(since) : Number.NaN;
  const out: LivoformResponse[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20 && out.length < max; page++) {
    const q = new URLSearchParams({ limit: "100" });
    if (since) q.set("since", since);
    if (cursor) q.set("cursor", cursor);
    const body = await api<{ data?: unknown[]; next?: string | null }>(token, `/forms/${encodeURIComponent(formId)}/responses?${q}`);
    for (const raw of body.data ?? []) {
      const r = normaliseResponse(raw, questions, title);
      if (r && !(Date.parse(r.submittedAt) <= after)) out.push(r);
    }
    cursor = typeof body.next === "string" && body.next ? body.next : null;
    if (!cursor) break;
  }
  return out.slice(0, max).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
}

/** New contacts to create: one per email not already known, keeping consent only when given. */
export function contactsToCreate(responses: LivoformResponse[], known: Set<string>) {
  const seen = new Set(known);
  const rows: { email: string; full_name: string | null; kind: "consumer"; consent: "opted_in" | "none"; consent_source: string | null; consent_at: string | null; source: { kind: "livoform"; form: string; response: string } }[] = [];
  for (const r of responses) {
    if (!r.email || seen.has(r.email)) continue;
    seen.add(r.email);
    rows.push({
      email: r.email,
      full_name: r.name,
      kind: "consumer",
      consent: r.consent ? "opted_in" : "none",
      consent_source: r.consent ? `Livoform form ${r.formTitle ?? r.formId}` : null,
      consent_at: r.consent ? r.submittedAt : null,
      source: { kind: "livoform", form: r.formId, response: r.id },
    });
  }
  return rows;
}

/** Rows for import_feedback(): responses with free text, linked to their contact. */
export function feedbackRows(responses: LivoformResponse[], contactIdByEmail: Map<string, string>) {
  return responses
    .filter((r) => r.text)
    .map((r) => ({
      source: "livoform" as const,
      external_id: `${r.formId}:${r.id}`.slice(0, 200),
      contact_id: r.email ? (contactIdByEmail.get(r.email) ?? null) : null,
      author: r.name,
      rating: r.rating,
      text: r.text!,
      created_at: r.submittedAt,
    }));
}
