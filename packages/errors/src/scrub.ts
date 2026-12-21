// Takes personal data out of an error before it leaves climbOS: no emails, phone numbers, page text, notes or URL queries.
// The web app, the runner and the Mac app's helper all send errors through scrubEvent.

const EMAIL = /[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g;
const URL_LIKE = /\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>()]+/gi;
// 7 or more digits, with spaces, dots, dashes or brackets between them and maybe a leading +.
const PHONE = /(?<![\w/])\+?\(?\d(?:[\s.()-]{0,2}\d){6,}(?![\w])/g;
const MOST = 300;

/** Text up to its query or fragment, without a sign-in part. Keeps addresses like app:///_next/x.js as they are. */
const noQuery = (raw: string) => raw.replace(/[?#].*$/, "").replace(/^([a-z][a-z\d+.-]*:\/\/)[^/@]*@/i, "$1");

/** A URL's origin and path: no sign-in part, query or fragment. */
function urlPath(raw: string): string {
  try {
    const u = new URL(raw);
    return u.origin === "null" ? noQuery(raw) : `${u.origin}${u.pathname}`;
  } catch {
    return noQuery(raw);
  }
}

/** Only the path of an address in a navigation breadcrumb, whether it came whole or as a path. */
function pathOnly(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  try { return new URL(raw, "http://x.invalid").pathname; } catch { return raw.replace(/[?#].*$/, ""); }
}

export function scrubText(text: string): string {
  return text.replace(URL_LIKE, urlPath).replace(EMAIL, "[email]").replace(PHONE, "[phone]").slice(0, MOST);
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
