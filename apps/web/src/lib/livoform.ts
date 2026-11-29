import "server-only";

// Livoform (forms and surveys) over OAuth. Livoform's public API isn't
// published yet, so every URL, scope and response shape here is a best guess,
// kept in this one file. Lines marked `// verify:` must be checked against
// Livoform's API before the connection goes live. Nothing else in the app
// knows Livoform's wire format: callers get LivoformResponse objects.

export const LIVOFORM_SCOPES = ["forms:read", "responses:read"]; // verify: scope names and separator.

/** Base URL of Livoform's API and OAuth server. */
function baseUrl(): string {
  return (process.env.LIVOFORM_URL?.trim() || "https://livoform.com").replace(/\/$/, ""); // verify: API host (maybe api.livoform.com).
}

function client() {
  const id = process.env.LIVOFORM_CLIENT_ID?.trim();
  const secret = process.env.LIVOFORM_CLIENT_SECRET?.trim();
  if (!id || !secret) throw new Error("Livoform isn't set up: LIVOFORM_CLIENT_ID and LIVOFORM_CLIENT_SECRET are missing.");
  return { id, secret };
}

/** True when the OAuth client and the token-sealing key are configured. */
export function livoformConfigured(): boolean {
  return Boolean(process.env.LIVOFORM_CLIENT_ID?.trim() && process.env.LIVOFORM_CLIENT_SECRET?.trim() && process.env.CONNECTIONS_KEY);
}

export function authUrl(redirectUri: string, state: string): string {
  const u = new URL(`${baseUrl()}/oauth/authorize`); // verify: authorize path.
  u.searchParams.set("client_id", client().id);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", LIVOFORM_SCOPES.join(" "));
  u.searchParams.set("state", state);
  return u.toString();
}

export type LivoformTokens = { access_token: string; refresh_token?: string; expires_in?: number; scope?: string; account?: { id?: string; name?: string; email?: string } };

async function tokenRequest(body: Record<string, string>): Promise<LivoformTokens> {
  // verify: token path, form-encoded vs JSON body, and whether `account` comes back with the tokens.
  const res = await fetch(`${baseUrl()}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(body),
  });
  if (!res.ok) throw new Error(`Livoform token request failed (${res.status}).`);
  const t = (await res.json()) as LivoformTokens;
  if (!t.access_token) throw new Error("Livoform didn't return an access token.");
  return t;
}

export function exchangeCode(code: string, redirectUri: string) {
  const { id, secret } = client();
  return tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: id, client_secret: secret });
}

export function refreshTokens(refreshToken: string) {
  const { id, secret } = client();
  return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: id, client_secret: secret });
}

async function api<T>(token: string, path: string): Promise<T> {
  const res = await fetch(`${baseUrl()}/api/v1${path}`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } }); // verify: API prefix.
  if (!res.ok) throw new Error(`Livoform request failed (${res.status}).`);
  return res.json() as Promise<T>;
}

export type LivoformForm = { id: string; title: string };

export async function listForms(token: string): Promise<LivoformForm[]> {
  // verify: GET /forms returns { data: [{ id, title }] } or a bare array.
  const body = await api<unknown>(token, "/forms");
  const rows = Array.isArray(body) ? body : ((body as { data?: unknown[] })?.data ?? []);
  return rows.flatMap((r) => {
    const o = r as Record<string, unknown>;
    return typeof o?.id === "string" ? [{ id: o.id, title: String(o.title ?? o.name ?? "Untitled form") }] : [];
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
  /** True only when the respondent ticked a marketing consent box. */
  consent: boolean;
  /** The free-text answers joined, for themes and sentiment. */
  text: string | null;
  /** A rating answer converted to 1–5 stars, if there was one. */
  rating: number | null;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Turns one raw response into a LivoformResponse, or null when it can't be
 * read. verify: the response shape. Assumed:
 * { id, form_id, form_title?, submitted_at, answers: [{ type, label?, value }] }
 * with answer types like email, name, text, long_text, rating (with max),
 * nps (0–10) and consent (boolean).
 */
export function normaliseResponse(raw: unknown): LivoformResponse | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" || typeof r.id === "number" ? String(r.id) : null;
  const formId = typeof r.form_id === "string" || typeof r.form_id === "number" ? String(r.form_id) : null;
  const submitted = typeof r.submitted_at === "string" ? new Date(r.submitted_at) : null;
  if (!id || !formId || !submitted || Number.isNaN(submitted.getTime())) return null;
  const answers = Array.isArray(r.answers) ? (r.answers as Record<string, unknown>[]) : [];

  let email: string | null = null;
  let name: string | null = null;
  let consent = false;
  let rating: number | null = null;
  const texts: string[] = [];
  for (const a of answers) {
    if (!a || typeof a !== "object") continue;
    const type = String(a.type ?? "");
    const v = a.value;
    if (type === "email" && typeof v === "string" && EMAIL.test(v.trim())) email = v.trim().toLowerCase();
    else if (type === "name" && typeof v === "string" && v.trim()) name = v.trim().slice(0, 200);
    else if (type === "consent") consent = v === true;
    else if ((type === "text" || type === "long_text") && typeof v === "string" && v.trim()) texts.push(v.trim());
    else if (type === "rating" && typeof v === "number" && rating === null) {
      const max = typeof a.max === "number" && a.max > 0 ? a.max : 5;
      rating = Math.round(Math.min(Math.max(v / max, 0), 1) * 5 * 10) / 10;
    } else if (type === "nps" && typeof v === "number" && rating === null) {
      rating = Math.round(Math.min(Math.max(v / 10, 0), 1) * 5 * 10) / 10;
    }
  }
  const text = texts.join("\n\n").slice(0, 10_000) || null;
  return {
    id,
    formId,
    formTitle: typeof r.form_title === "string" ? r.form_title : null,
    submittedAt: submitted.toISOString(),
    email,
    name,
    consent,
    text,
    rating,
  };
}

/** Responses submitted after `since` (ISO), oldest first, up to `max`. */
export async function listResponses(token: string, formId: string, since: string | null, max = 1000): Promise<LivoformResponse[]> {
  const out: LivoformResponse[] = [];
  let cursor: string | null = null;
  // verify: pagination (cursor vs page), the `since` filter name and page size.
  for (let page = 0; page < 20 && out.length < max; page++) {
    const q = new URLSearchParams({ limit: "100" });
    if (since) q.set("submitted_after", since);
    if (cursor) q.set("cursor", cursor);
    const body = await api<{ data?: unknown[]; next_cursor?: string | null }>(token, `/forms/${encodeURIComponent(formId)}/responses?${q}`);
    for (const raw of body.data ?? []) {
      const r = normaliseResponse(raw);
      if (r) out.push(r);
    }
    cursor = body.next_cursor ?? null;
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
