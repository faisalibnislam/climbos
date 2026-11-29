// Livoform (forms and surveys) over OAuth: the API client and the response
// import, shared by the web app (inline, WORKER_ENABLED off) and the worker
// (livoform_import job). The web app keeps the sign-in start and callback
// (apps/web/src/lib/livoform.ts); settings come in as an env object so both
// sides read the same variables.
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

import { analyseOne } from "./feedback";

export const LIVOFORM_SCOPES = ["forms:read", "responses:read"]; // space-separated in `scope`

/** The variables Livoform's settings come from (process.env on either side): LIVOFORM_URL, LIVOFORM_CLIENT_ID, APP_URL. */
export type LivoformEnv = Record<string, string | undefined>;

/** Livoform's site, which is both its OAuth server and its API host. */
export function livoformBaseFrom(env: LivoformEnv): string {
  return (env.LIVOFORM_URL?.trim() || "https://livoform.com").replace(/\/+$/, "");
}

/** climbOS's public address (APP_URL), without a trailing slash. */
export function appUrlFrom(env: LivoformEnv): string | null {
  const u = env.APP_URL?.trim();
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
export function metadataDocumentUrlFrom(env: LivoformEnv): string | null {
  const app = appUrlFrom(env);
  return app && publicHttps(app) ? `${app}/api/connections/livoform/client` : null;
}

/** LIVOFORM_CLIENT_ID (a registered client) when set, else the metadata document's address. */
export function livoformClientIdFrom(env: LivoformEnv): string | null {
  return env.LIVOFORM_CLIENT_ID?.trim() || metadataDocumentUrlFrom(env);
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Where Livoform is and who climbOS is to it. */
export type LivoformClient = { base: string; clientId: string | null; fetch?: FetchLike };

export const livoformClientFrom = (env: LivoformEnv, fetch?: FetchLike): LivoformClient => ({
  base: livoformBaseFrom(env),
  clientId: livoformClientIdFrom(env),
  ...(fetch ? { fetch } : {}),
});

// Reads globalThis.fetch at call time, so tests can stub it.
const doFetch = (c: LivoformClient): FetchLike => c.fetch ?? ((url, init) => globalThis.fetch(url, init));

/** The audience climbOS asks tokens for (RFC 8707); Livoform accepts /api/v2. */
export const livoformResource = (c: Pick<LivoformClient, "base">) => `${c.base}/api/v2`;

/** A request Livoform answered with an error status (the message never includes tokens). */
export class LivoformApiError extends Error {
  override name = "LivoformApiError";
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** True when trying again can't help: Livoform refused the grant, the token or the request (4xx other than 429). */
export const isPermanentLivoformError = (e: unknown) => e instanceof LivoformApiError && e.status >= 400 && e.status < 500 && e.status !== 429;

export type LivoformTokens = { access_token: string; token_type?: string; refresh_token?: string; expires_in?: number; scope?: string };

async function tokenRequest(c: LivoformClient, body: Record<string, string>): Promise<LivoformTokens> {
  const res = await doFetch(c)(`${c.base}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(body),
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
    throw new LivoformApiError(`Livoform token request failed (${res.status}${code ? ` ${code.slice(0, 40)}` : ""}).`, res.status);
  }
  const t = (await res.json()) as LivoformTokens;
  if (!t.access_token) throw new Error("Livoform didn't return an access token.");
  return t;
}

export function exchangeLivoformCode(c: LivoformClient, code: string, redirectUri: string, codeVerifier: string) {
  if (!c.clientId) throw new Error("Livoform isn't set up.");
  return tokenRequest(c, { grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: c.clientId, code_verifier: codeVerifier, resource: livoformResource(c) });
}

/** Swaps a refresh token. Livoform replaces it every time: always keep the new one. */
export function refreshLivoformTokens(c: LivoformClient, refreshToken: string) {
  if (!c.clientId) throw new Error("Livoform isn't set up.");
  return tokenRequest(c, { grant_type: "refresh_token", refresh_token: refreshToken, client_id: c.clientId, resource: livoformResource(c) });
}

async function api<T>(c: LivoformClient, token: string, path: string): Promise<T> {
  const res = await doFetch(c)(`${c.base}/api/v2${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  // Errors are { error: { status, message } }: 401 bad or expired token, 403
  // missing scope, 404 not found, 429 over the per-minute limit.
  if (!res.ok) throw new LivoformApiError(`Livoform request failed (${res.status}).`, res.status);
  return res.json() as Promise<T>;
}

export type LivoformAccount = { id: string; name: string | null; email: string | null };

/** GET /api/v2/me: { id, name, email, plan }. */
export async function getLivoformAccount(c: LivoformClient, token: string): Promise<LivoformAccount | null> {
  const me = await api<Record<string, unknown>>(c, token, "/me");
  if (typeof me?.id !== "string" || !me.id) return null;
  return { id: me.id, name: typeof me.name === "string" ? me.name : null, email: typeof me.email === "string" ? me.email : null };
}

export type LivoformForm = { id: string; title: string };

/** GET /api/v2/forms: { data: [{ id, title, status, responses, ... }] }, newest change first, up to 200. */
export async function listLivoformForms(c: LivoformClient, token: string): Promise<LivoformForm[]> {
  const body = await api<{ data?: unknown[] }>(c, token, "/forms");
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
async function formQuestions(c: LivoformClient, token: string, formId: string): Promise<{ title: string | null; questions: Map<string, LivoformQuestion> }> {
  const form = await api<{ title?: unknown; questions?: unknown[] }>(c, token, `/forms/${encodeURIComponent(formId)}`);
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
export async function listLivoformResponses(c: LivoformClient, token: string, formId: string, since: string | null, max = 1000): Promise<LivoformResponse[]> {
  const { title, questions } = await formQuestions(c, token, formId);
  const after = since ? Date.parse(since) : Number.NaN;
  const out: LivoformResponse[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20 && out.length < max; page++) {
    const q = new URLSearchParams({ limit: "100" });
    if (since) q.set("since", since);
    if (cursor) q.set("cursor", cursor);
    const body = await api<{ data?: unknown[]; next?: string | null }>(c, token, `/forms/${encodeURIComponent(formId)}/responses?${q}`);
    for (const raw of body.data ?? []) {
      const r = normaliseResponse(raw, questions, title);
      if (r && !(Date.parse(r.submittedAt) <= after)) out.push(r);
    }
    cursor = typeof body.next === "string" && body.next ? body.next : null;
    if (!cursor) break;
  }
  return out.slice(0, max).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
}

export type LivoformContactRow = {
  email: string;
  full_name: string | null;
  kind: "consumer";
  consent: "opted_in" | "none";
  consent_source: string | null;
  consent_at: string | null;
  source: { kind: "livoform"; form: string; response: string };
};

/** New contacts to create: one per email not already known, keeping consent only when given. */
export function contactsToCreate(responses: LivoformResponse[], known: Set<string>): LivoformContactRow[] {
  const seen = new Set(known);
  const rows: LivoformContactRow[] = [];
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

export type LivoformFeedbackRow = ReturnType<typeof feedbackRows>[number] & { sentiment: number; themes: string[] };

// ---------------------------------------------------------------------------
// The import
// ---------------------------------------------------------------------------

/** What is sealed on a Livoform connection. */
export type LivoformSealed = { refresh: string | null; access: string; expiresAt: number | null };

/** The most responses one import reads. */
export const MAX_LIVOFORM_RESPONSES = 2_000;
const FEEDBACK_BATCH = 1_000;

/** Storage for one import; the web app passes Supabase calls, the worker SQL as the person who asked. */
export type LivoformImportPort = {
  /** The connection's tokens, opened. */
  tokens(): Promise<LivoformSealed>;
  /** Saves renewed tokens straight away (Livoform rotates the refresh token). */
  saveTokens(next: LivoformSealed): Promise<void>;
  /** contacts_by_email(): lower-case email to contact id. */
  contactsByEmail(emails: string[]): Promise<Record<string, string>>;
  /** Adds contacts in one insert; returns the rows saved. Logs and returns [] when the insert fails. */
  insertContacts(rows: LivoformContactRow[]): Promise<{ id: string; email: string | null }[]>;
  /** import_feedback() for one batch; returns the rows added. */
  importFeedback(rows: LivoformFeedbackRow[]): Promise<number>;
  /** set_connection_settings() with these two keys merged into the connection's settings. */
  markImported(patch: { lastImportAt: string; lastImportRunAt: string }): Promise<void>;
};

export type LivoformImportResult =
  | { kind: "unreachable"; error: unknown }
  | { kind: "none" }
  | { kind: "feedback_failed"; responses: number; added: number; error: unknown }
  | { kind: "done"; responses: number; added: number; feedback: number };

/** The worker is shutting down before anything was written: the import can run again. */
export class LivoformImportStopped extends Error {
  override name = "LivoformImportStopped";
  constructor() {
    super("Stopped before importing; it will run again.");
  }
}

/**
 * Pulls Livoform responses newer than `since` into contacts (with the
 * consent given) and feedback, then records how far it got.
 */
export async function importLivoformResponses(o: {
  client: LivoformClient;
  port: LivoformImportPort;
  since: string | null;
  now?: () => number;
  /** Checked before the first write; when true the import throws LivoformImportStopped. */
  shouldStop?: () => boolean;
}): Promise<LivoformImportResult> {
  const now = o.now ?? Date.now;
  const { client, port, since } = o;
  const iso = () => new Date(now()).toISOString();

  let responses: LivoformResponse[] = [];
  try {
    const tokens = await port.tokens();
    let access = tokens.access;
    if (tokens.refresh && (!tokens.expiresAt || tokens.expiresAt < now() + 60_000)) {
      const t = await refreshLivoformTokens(client, tokens.refresh);
      access = t.access_token;
      // Keep the newest refresh token if Livoform rotates it.
      await port.saveTokens({ refresh: t.refresh_token ?? tokens.refresh, access, expiresAt: t.expires_in ? now() + t.expires_in * 1000 : null });
    }
    for (const form of await listLivoformForms(client, access)) {
      if (responses.length >= MAX_LIVOFORM_RESPONSES) break;
      responses = responses.concat(await listLivoformResponses(client, access, form.id, since, MAX_LIVOFORM_RESPONSES - responses.length));
    }
  } catch (e) {
    return { kind: "unreachable", error: e };
  }
  if (o.shouldStop?.()) throw new LivoformImportStopped();
  if (!responses.length) {
    const at = iso();
    await port.markImported({ lastImportAt: at, lastImportRunAt: at });
    return { kind: "none" };
  }

  // Contacts: find the ones we already have by email, add the rest.
  const emails = [...new Set(responses.flatMap((r) => (r.email ? [r.email] : [])))];
  const known = new Map<string, string>();
  if (emails.length) {
    for (const [email, id] of Object.entries(await port.contactsByEmail(emails))) known.set(email, id);
  }
  const fresh = contactsToCreate(responses, new Set(known.keys()));
  let added = 0;
  if (fresh.length) {
    const saved = await port.insertContacts(fresh);
    for (const c of saved) if (c.email) known.set(String(c.email).toLowerCase(), c.id);
    added = saved.length;
  }

  const rows = feedbackRows(responses, known).map((r) => {
    const a = analyseOne({ text: r.text, rating: r.rating });
    return { ...r, sentiment: a.sentiment, themes: a.keyphrases };
  });
  let feedback = 0;
  for (let i = 0; i < rows.length; i += FEEDBACK_BATCH) {
    try {
      feedback += await port.importFeedback(rows.slice(i, i + FEEDBACK_BATCH));
    } catch (e) {
      return { kind: "feedback_failed", responses: responses.length, added, error: e };
    }
  }
  const newest = responses.reduce((m, r) => (r.submittedAt > m ? r.submittedAt : m), since ?? "");
  await port.markImported({ lastImportAt: newest || iso(), lastImportRunAt: iso() });
  return { kind: "done", responses: responses.length, added, feedback };
}

/** What the person is told about an import. */
export function livoformImportMessage(r: LivoformImportResult): { ok: string } | { error: string } {
  if (r.kind === "unreachable") return { error: "We couldn't reach Livoform. Try again, or reconnect it." };
  if (r.kind === "none") return { ok: "No new responses since the last import." };
  if (r.kind === "feedback_failed") return { error: "Contacts were added, but the answers couldn't be saved. Try again." };
  return { ok: `Imported ${r.responses} responses: ${r.added} new contacts, ${r.feedback} pieces of feedback.` };
}
