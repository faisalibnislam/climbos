// Error tracking for the engine (Sentry). The DSN, environment and release
// are baked in at build time (scripts/error-tracking-config.mjs); with no DSN
// nothing is loaded or sent. Reports are scrubbed exactly like the web app's
// (apps/web/src/lib/error-tracking.ts): no emails, secrets, headers, query
// strings, stack-frame variables or home folder names. The machine's name is
// replaced with "mac".
//
// What is reported: crashes and unhandled promise rejections (the SDK's
// defaults), jobs that have used up their attempts, and the interface's
// server stopping on its own. The web server and the app window report
// through the web app's own set-up, with the same DSN.
import { sentryOptions } from "../../../web/src/lib/error-tracking";

declare const __CLIMBOS_SENTRY_DSN__: string;
declare const __CLIMBOS_SENTRY_ENVIRONMENT__: string;
declare const __CLIMBOS_SENTRY_RELEASE__: string;

// Unbundled runs (tests) have no build-time values.
const DSN = typeof __CLIMBOS_SENTRY_DSN__ === "string" ? __CLIMBOS_SENTRY_DSN__ : "";
const ENVIRONMENT = typeof __CLIMBOS_SENTRY_ENVIRONMENT__ === "string" ? __CLIMBOS_SENTRY_ENVIRONMENT__ : "local";
const RELEASE = typeof __CLIMBOS_SENTRY_RELEASE__ === "string" ? __CLIMBOS_SENTRY_RELEASE__ : undefined;

type SentryNode = typeof import("@sentry/node");
let sentry: SentryNode | null = null;

/** Settings the web app's server needs to report under the same project, release and environment. */
export function webServerEnv(): Record<string, string> {
  if (!DSN) return {};
  return { SENTRY_DSN: DSN, SENTRY_ENVIRONMENT: ENVIRONMENT };
}

export const errorTrackingOn = () => DSN !== "";

/** Starts error tracking; resolves once the SDK is ready (immediately when off). */
export async function startErrorTracking(): Promise<void> {
  if (!DSN || sentry) return;
  try {
    const S = await import("@sentry/node");
    const base = sentryOptions(DSN, ENVIRONMENT);
    S.init({
      ...base,
      release: RELEASE,
      serverName: "mac",
      // Errors only: no performance tracing, so no automatic instrumentation of libraries.
      defaultIntegrations: false,
      integrations: [
        S.onUncaughtExceptionIntegration(),
        S.onUnhandledRejectionIntegration({ mode: "warn" }),
        S.linkedErrorsIntegration(),
        S.dedupeIntegration(),
        S.functionToStringIntegration(),
        S.nodeContextIntegration(),
        S.contextLinesIntegration(),
      ],
      initialScope: { tags: { app: "mac", process: "engine" } },
    });
    sentry = S;
  } catch (e) {
    console.error("Error tracking didn't start:", e instanceof Error ? e.message : String(e));
  }
}

/** Reports an error with a little context (tags only: short, non-personal values). */
export function reportError(error: unknown, tags: Record<string, string | number> = {}): void {
  if (!sentry) return;
  sentry.withScope((scope) => {
    for (const [k, v] of Object.entries(tags)) scope.setTag(k, String(v));
    sentry!.captureException(error instanceof Error ? error : new Error(String(error)));
  });
}

/** Reports something that went wrong without an exception. */
export function reportProblem(message: string, tags: Record<string, string | number> = {}): void {
  if (!sentry) return;
  sentry.withScope((scope) => {
    for (const [k, v] of Object.entries(tags)) scope.setTag(k, String(v));
    // A named error rather than captureMessage: Sentry then titles the issue "Problem: <message>", not after an SDK function.
    const problem = new Error(message);
    problem.name = "Problem";
    sentry!.captureException(problem);
  });
}

/** Sends what is queued before the engine exits. */
export async function flushErrorTracking(ms = 2000): Promise<void> {
  if (sentry) await sentry.flush(ms).catch(() => false);
}
