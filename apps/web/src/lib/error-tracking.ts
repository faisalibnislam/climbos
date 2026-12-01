// Error tracking settings shared by the browser, server and edge set-up
// (src/instrumentation.ts, src/instrumentation-client.ts). Reports go to our
// GlitchTip (Sentry-compatible) only when a DSN is set; without one nothing
// is loaded or sent.
//
// Every event is scrubbed before it leaves: no cookies, no auth or other
// headers, no request bodies, no query strings, no email addresses and no
// values under keys that look secret, and no home folder names in file paths
// (/Users/<name>/ becomes ~/). Users are identified by id only.

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+(:[^/\s@]*)?@/gi;
// A path or URL (any token with a slash) followed by a query string.
const URL_QUERY = /([^\s?#"'<>]*\/[^\s?#"'<>]*)\?[^\s#"'<>]*/g;
// A macOS or Linux home folder, which carries the person's account name.
const HOME_DIR = /\/(?:Users|home)\/[^/\s"'<>]+(?=\/)/g;
const SECRET_KEY = /pass(word)?|secret|token|api[-_]?key|apikey|auth|cookie|session|credential|private|database_?url|connection_?string|dsn|email/i;
const KEEP_HEADERS = new Set(["user-agent", "content-type", "accept-language"]);
const REDACTED = "[redacted]";

/** Removes emails, credentials in URLs, query strings and home folder names from free text. */
export function scrubText(s: string): string {
  return s.replace(URL_CREDENTIALS, `$1${REDACTED}@`).replace(URL_QUERY, "$1").replace(EMAIL, "[email]").replace(HOME_DIR, "~");
}

/** Drops the query string and fragment of a URL. */
export function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return scrubText(cut === -1 ? url : url.slice(0, cut));
}

function scrubDeep(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[deep]";
  if (typeof value === "string") return scrubText(value);
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? REDACTED : scrubDeep(v, depth + 1);
    return out;
  }
  return value;
}

type Frame = { vars?: unknown; filename?: string; abs_path?: string };
type Breadcrumb = { message?: string; data?: Record<string, unknown> };
/** The parts of a Sentry event we touch; anything else passes through. */
export type ScrubbableEvent = {
  message?: string;
  user?: { id?: string | number };
  request?: {
    url?: string;
    headers?: Record<string, string>;
    cookies?: unknown;
    data?: unknown;
    query_string?: unknown;
    env?: unknown;
  };
  exception?: { values?: Array<{ value?: string; stacktrace?: { frames?: Frame[] } }> };
  breadcrumbs?: Breadcrumb[];
  extra?: Record<string, unknown>;
  contexts?: Record<string, unknown>;
  tags?: Record<string, unknown>;
  transaction?: string;
};

export function scrubBreadcrumb<B extends Breadcrumb>(b: B): B {
  const out = { ...b };
  if (typeof out.message === "string") out.message = scrubText(out.message);
  if (out.data) {
    const data: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(out.data)) {
      if (SECRET_KEY.test(k)) data[k] = REDACTED;
      else if (typeof v === "string" && (k === "url" || k === "from" || k === "to")) data[k] = stripQuery(v);
      else data[k] = scrubDeep(v);
    }
    out.data = data;
  }
  return out;
}

/** Local variables in stack frames can hold anything, so they never leave; file paths lose the home folder name. */
function withoutVars<F extends Frame>(frame: F): Omit<F, "vars"> {
  const rest = { ...frame };
  delete rest.vars;
  if (typeof rest.filename === "string") rest.filename = rest.filename.replace(HOME_DIR, "~");
  if (typeof rest.abs_path === "string") rest.abs_path = rest.abs_path.replace(HOME_DIR, "~");
  return rest;
}

export function scrubEvent<E extends ScrubbableEvent>(event: E): E {
  const e: E = { ...event };
  if (typeof e.message === "string") e.message = scrubText(e.message);
  if (typeof e.transaction === "string") e.transaction = stripQuery(e.transaction);
  if (e.user) e.user = e.user.id === undefined ? {} : { id: e.user.id };
  if (e.request) {
    const r = { ...e.request };
    delete r.cookies;
    delete r.data;
    delete r.query_string;
    delete r.env;
    if (typeof r.url === "string") r.url = stripQuery(r.url);
    if (r.headers) {
      const kept: Record<string, string> = {};
      for (const [k, v] of Object.entries(r.headers)) if (KEEP_HEADERS.has(k.toLowerCase())) kept[k] = v;
      r.headers = kept;
    }
    e.request = r;
  }
  if (e.exception?.values) {
    e.exception = {
      ...e.exception,
      values: e.exception.values.map((v) => ({
        ...v,
        ...(typeof v.value === "string" ? { value: scrubText(v.value) } : {}),
        ...(v.stacktrace?.frames
          ? { stacktrace: { ...v.stacktrace, frames: v.stacktrace.frames.map(withoutVars) } }
          : {}),
      })),
    };
  }
  if (e.breadcrumbs) e.breadcrumbs = e.breadcrumbs.map(scrubBreadcrumb);
  if (e.extra) e.extra = scrubDeep(e.extra) as Record<string, unknown>;
  if (e.contexts) e.contexts = scrubDeep(e.contexts) as Record<string, unknown>;
  if (e.tags) e.tags = scrubDeep(e.tags) as Record<string, unknown>;
  return e;
}

/**
 * Options for Sentry.init in every runtime. `dataCollection` already stops
 * the SDK collecting cookies, headers, bodies, query strings and user details;
 * beforeSend and beforeBreadcrumb are the second line.
 */
export function sentryOptions(dsn: string, environment: string | undefined) {
  return {
    dsn,
    environment: environment || "production",
    release: process.env.NEXT_PUBLIC_SENTRY_RELEASE || undefined,
    // Errors only; GlitchTip performance data is not used yet.
    tracesSampleRate: 0,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      genAI: { inputs: false, outputs: false },
    },
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  };
}
