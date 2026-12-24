// Error tracking for the runner and the Mac app's helper. Off, with Sentry never loaded, until SENTRY_DSN is set.
import { codesOnly, collectNothing, scrubEvent } from "./scrub.ts";

type Sentry = typeof import("@sentry/node");
let loading: Promise<Sentry | null> | null = null;

/** Starts error tracking when SENTRY_DSN is set. Returns whether it did. */
export function startErrors(o: { app: "runner" | "helper"; release?: string }): boolean {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn || loading) return Boolean(dsn && loading);
  loading = import("@sentry/node").then((Sentry) => {
    Sentry.init({
      dsn,
      environment: process.env.CLIMBOS_ENV || "production",
      release: o.release ?? process.env.CLIMBOS_RELEASE,
      dataCollection: collectNothing,
      tracesSampleRate: 0,
      defaultIntegrations: false,
      // A promise nobody caught is carryOn's to tell of.
      integrations: [Sentry.onUncaughtExceptionIntegration()],
      beforeSend: (event, hint) => scrubEvent(codesOnly(event, hint.originalException)),
      beforeBreadcrumb: () => null,
      initialScope: { tags: { app: o.app } },
    });
    return Sentry;
  }).catch((e: unknown) => {
    // A Sentry that can't load or start is only noted: it never stops a test.
    console.error("errors", e instanceof Error ? e.message : e);
    return null;
  });
  return true;
}

/** Reports an error that was caught. Does nothing until startErrors has started. */
export function reportError(e: unknown, tags?: { run?: string; route?: string }): void {
  void loading?.then((Sentry) => { Sentry?.captureException(e, tags ? { tags } : undefined); });
}
let going = false;
/**
 * Keeps the process up when a promise fails and nobody caught it. A tested page can cause that through the browser's own channel, and every test on the machine would end with it.
 * The failure is reported and written down. An error thrown outside a promise still stops the process, since nothing is known of its state then.
 */
export function carryOn(): void {
  if (going) return;
  going = true;
  process.on("unhandledRejection", (e) => { console.error("nobody caught", e instanceof Error ? e.message : String(e).slice(0, 300)); reportError(e instanceof Error ? e : new Error("A promise failed and nobody caught it")); });
}
