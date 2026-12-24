// Takes personal data out of an error before it leaves climbOS: no emails, phone numbers, page text, notes or URL queries.
// The web app, the runner and the Mac app's helper all send errors through scrubEvent.

const EMAIL = /[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g;
const URL_LIKE = /\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>()]+/gi;
// Ids and dates first, so they stay as they are; then 7 or more digits, with spaces, dots, dashes or brackets
// between them and maybe a leading +, which is taken for a phone number.
const ID_DATE_PHONE = new RegExp([
  /\b[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\b/.source,
  /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?![\w])/.source,
  /(?<![\w/])(\+?\(?\d(?:[\s.()-]{0,2}\d){6,})(?![\w])/.source,
].join("|"), "gi");
// Text a page or a person wrote: anything in quotes, and markup from the first tag to the last.
const QUOTED = /'[^'\n]*'|"[^"\n]*"|`[^`\n]*`|‘[^’\n]*’|“[^”\n]*”/g;
const MARKUP = /<[a-z!/][^\n]*>/gi;
// The tokens of connected Google and Meta accounts, and the pretend ones tests use.
const TOKEN = /ya29\.[\w-]+(?:\.[\w-]+)*|GOCSPX-[\w-]+|(?<=%[\da-f]{2}|\b)(?:1(?:\/\/|%2f%2f)[\w-]+|EAA[a-z0-9]{20,}|fake-(?:access|refresh|meta)-\w+)/gi;
const MOST = 300;

/** Text up to its query or fragment, without a sign-in part. Keeps addresses like app:///_next/x.js as they are. */
const noQuery = (raw: string) => raw.replace(/[?#].*$/, "").replace(/^([a-z][a-z\d+.-]*:\/\/)[^/@]*@/i, "$1");

/** Pages whose address is the key to them: whoever reads it could open the report, answer for the person or start a test. */
const SECRET = /^(\/(?:r|stop|audit(?:\/news)?|api\/updated|link|connect)\/)[^/?#]+/;
const noSecret = (path: string) => path.replace(SECRET, "$1[secret]");
/** A URL's origin and path: no sign-in part, query, fragment or secret. */
function urlPath(raw: string): string {
  try {
    const u = new URL(raw);
    return u.origin === "null" ? noQuery(raw) : `${u.origin}${/(^|\.)climbos\.app$|^localhost$/.test(u.hostname) || SECRET.test(u.pathname) ? noSecret(u.pathname) : u.pathname}`;
  } catch {
    return noQuery(raw);
  }
}

/** Only the path of an address in a navigation breadcrumb, whether it came whole or as a path. */
function pathOnly(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  try { return noSecret(new URL(raw, "http://x.invalid").pathname); } catch { return noSecret(raw.replace(/[?#].*$/, "")); }
}

/** The first line only, without tokens, quoted text, markup, emails, phone numbers or URL queries, at most 300 characters. */
export function scrubText(text: string): string {
  const first = text.trimStart().split("\n", 1)[0]!.trimEnd();
  return first.replace(TOKEN, "[token]").replace(MARKUP, "…").replace(QUOTED, (q) => `${q[0]}…${q.at(-1)}`).replace(URL_LIKE, urlPath).replace(EMAIL, "[email]")
    .replace(ID_DATE_PHONE, (m, phone?: string) => (phone ? "[phone]" : m)).slice(0, MOST);
}

type Frame = { vars?: unknown; filename?: string; abs_path?: string };
type Breadcrumb = { category?: string; message?: string; data?: Record<string, unknown> };
type Trace = { frames?: Frame[] };
/** The parts of a Sentry event this file reads. Everything else is left as it is. */
export type SentryLikeEvent = {
  message?: string;
  logentry?: { message?: string; params?: unknown[] };
  transaction?: string;
  server_name?: string;
  request?: { url?: string; method?: string };
  user?: unknown;
  extra?: unknown;
  sdkProcessingMetadata?: unknown;
  contexts?: Record<string, unknown>;
  tags?: Record<string, unknown>;
  exception?: { values?: { value?: string; stacktrace?: Trace }[] };
  threads?: { values?: { stacktrace?: Trace }[] };
  breadcrumbs?: Breadcrumb[];
};

/** What Sentry may collect by itself: nothing. Sentry 11 has this in place of sendDefaultPii: false. */
export const collectNothing = {
  userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false, graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false }, mcp: { inputs: false, outputs: false }, databaseQueryData: false, queues: false, stackFrameVariables: false,
};

const CONTEXTS = new Set(["os", "runtime", "browser", "device", "app"]);
const TAGS = new Set(["app", "env", "release", "run", "route"]);
const keep = <T>(o: Record<string, T> | undefined, names: Set<string>) => o && Object.fromEntries(Object.entries(o).filter(([k]) => names.has(k)));

function frames(list: Frame[] | undefined): Frame[] | undefined {
  return list?.map(({ vars: _, ...f }) => ({
    ...f,
    ...(typeof f.filename === "string" ? { filename: noQuery(f.filename) } : {}),
    ...(typeof f.abs_path === "string" ? { abs_path: noQuery(f.abs_path) } : {}),
  }));
}

/** A navigation breadcrumb with paths only and a scrubbed message. */
export function scrubBreadcrumb<B extends Breadcrumb>(b: B): B | null {
  if (b.category !== "navigation") return null;
  const out: Breadcrumb = { ...b };
  if (typeof b.message === "string") out.message = scrubText(b.message);
  if (b.data) {
    const data: Record<string, unknown> = {}, from = pathOnly(b.data.from), to = pathOnly(b.data.to);
    if (from !== undefined) data.from = from;
    if (to !== undefined) data.to = to;
    out.data = data;
  }
  return out as B;
}

/** A known code from an error, never its words: a cloud or system error's code, an HTTP status, or why Claude stopped. */
function codeOf(e: unknown): string {
  if (!e || typeof e !== "object") return "";
  const o = e as { code?: unknown; status?: unknown; needs?: unknown; stopsRun?: unknown };
  if (typeof o.code === "string" && /^[\w.-]{1,40}$/.test(o.code)) return o.code;
  if (typeof o.status === "number") return `status ${o.status}`;
  if (typeof o.needs === "string") return o.needs;
  if (o.stopsRun === true) return "stops_run";
  return "";
}

/**
 * For the runner and the helper, whose errors often quote a page or a person: each exception keeps only its class
 * and a known code, and the event loses its message. `original` is the error that was thrown.
 */
export function codesOnly<E extends SentryLikeEvent>(event: E, original: unknown): E {
  const { message: _m, logentry: _l, ...rest } = event;
  const out: SentryLikeEvent = { ...rest }, values = event.exception?.values;
  if (values) {
    const name = original instanceof Error ? (original.name !== "Error" ? original.name : original.constructor.name) : "";
    out.exception = { ...event.exception, values: values.map((v, n) => (n === values.length - 1
      ? { ...v, ...(name && name !== "Error" ? { type: name } : {}), value: codeOf(original) }
      : { ...v, value: "" })) };
  }
  return out as E;
}

export function scrubEvent<E extends SentryLikeEvent>(event: E): E {
  const { user: _u, extra: _e, server_name: _s, sdkProcessingMetadata: _m, ...rest } = event;
  const out: SentryLikeEvent = { ...rest };
  if (event.request) {
    const { url, method } = event.request;
    out.request = { ...(typeof url === "string" ? { url: urlPath(url) } : {}), ...(typeof method === "string" ? { method } : {}) };
  }
  if (event.contexts) out.contexts = keep(event.contexts, CONTEXTS);
  if (event.tags) out.tags = keep(event.tags, TAGS);
  if (typeof event.message === "string") out.message = scrubText(event.message);
  if (event.logentry) out.logentry = typeof event.logentry.message === "string" ? { message: scrubText(event.logentry.message) } : {};
  if (typeof event.transaction === "string") out.transaction = noQuery(event.transaction);
  if (event.exception?.values) {
    out.exception = { ...event.exception, values: event.exception.values.map((v) => ({
      ...v,
      ...(typeof v.value === "string" ? { value: scrubText(v.value) } : {}),
      ...(v.stacktrace ? { stacktrace: { ...v.stacktrace, frames: frames(v.stacktrace.frames) } } : {}),
    })) };
  }
  if (event.threads?.values) {
    out.threads = { ...event.threads, values: event.threads.values.map((t) => (t.stacktrace ? { ...t, stacktrace: { ...t.stacktrace, frames: frames(t.stacktrace.frames) } } : t)) };
  }
  if (event.breadcrumbs) out.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb).filter((b): b is Breadcrumb => b !== null);
  return out as E;
}
