// Error tracking for the worker: GlitchTip through the Sentry Node SDK.
// Off unless SENTRY_DSN is set. Only crashes and jobs that failed for good
// (after their last retry) are reported, with the task name and job id but
// never the job's payload. Every event is scrubbed like the logs, and email
// addresses and query strings are taken out as well.

import { redact, redactString } from "./log";

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const URL_QUERY = /([^\s?#"'<>]*\/[^\s?#"'<>]*)\?[^\s#"'<>]*/g;

export function scrubText(s: string): string {
  return redactString(s).replace(URL_QUERY, "$1").replace(EMAIL, "[email]");
}

function scrubDeep(value: unknown): unknown {
  const r = redact(value);
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return scrubText(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = /email/i.test(k) ? "[redacted]" : walk(x);
      return out;
    }
    return v;
  };
  return walk(r);
}

/** The parts of a Sentry event we touch; everything else passes through. */
export type ScrubbableEvent = {
  message?: string;
  user?: { id?: string | number };
  request?: unknown;
  exception?: { values?: Array<{ value?: string; stacktrace?: { frames?: Array<{ vars?: unknown }> } }> };
  breadcrumbs?: Array<{ message?: string; data?: Record<string, unknown> }>;
  extra?: Record<string, unknown>;
  contexts?: Record<string, unknown>;
  tags?: Record<string, unknown>;
};

/** Local variables in stack frames can hold anything, so they never leave. */
function withoutVars<F extends { vars?: unknown }>(frame: F): Omit<F, "vars"> {
  const rest = { ...frame };
  delete rest.vars;
  return rest;
}

export function scrubEvent<E extends ScrubbableEvent>(event: E): E {
  const e: E = { ...event };
  if (typeof e.message === "string") e.message = scrubText(e.message);
  if (e.user) e.user = e.user.id === undefined ? {} : { id: e.user.id };
  delete e.request;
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
  if (e.breadcrumbs) {
    e.breadcrumbs = e.breadcrumbs.map((b) => ({
      ...b,
      ...(typeof b.message === "string" ? { message: scrubText(b.message) } : {}),
      ...(b.data ? { data: scrubDeep(b.data) as Record<string, unknown> } : {}),
    }));
  }
  if (e.extra) e.extra = scrubDeep(e.extra) as Record<string, unknown>;
  if (e.contexts) e.contexts = scrubDeep(e.contexts) as Record<string, unknown>;
  if (e.tags) e.tags = scrubDeep(e.tags) as Record<string, unknown>;
  return e;
}

export type ErrorTracker = {
  capture(error: unknown, context?: { task?: string; jobId?: string; attempts?: number }): void;
  /** Sends anything queued; resolves within the timeout either way. */
  flush(timeoutMs?: number): Promise<void>;
};

const OFF: ErrorTracker = { capture: () => {}, flush: async () => {} };

export async function startErrorTracking(env: NodeJS.ProcessEnv = process.env): Promise<ErrorTracker> {
  const dsn = env.SENTRY_DSN?.trim();
  if (!dsn) return OFF;
  const Sentry = await import("@sentry/node");
  Sentry.init({
    dsn,
    environment: env.SENTRY_ENVIRONMENT?.trim() || "production",
    release: env.SENTRY_RELEASE?.trim() || env.FLY_IMAGE_REF || undefined,
    serverName: "climbos-worker",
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
  });
  return {
    capture(error, context) {
      Sentry.withScope((scope) => {
        if (context?.task) scope.setTag("task", context.task);
        if (context?.jobId) scope.setTag("job_id", context.jobId);
        if (context?.attempts !== undefined) scope.setExtra("attempts", context.attempts);
        Sentry.captureException(error);
      });
    },
    async flush(timeoutMs = 2_000) {
      await Sentry.flush(timeoutMs).catch(() => false);
    },
  };
}
