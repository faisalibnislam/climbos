// Error tracking in the browser. Sentry is large, so it is loaded when something first goes wrong and never before. Off until NEXT_PUBLIC_SENTRY_DSN is set at build time.
// Reports go to climbOS's own /api/errors, which scrubs them again, so the page only ever talks to climbOS.
import { collectNothing, scrubBreadcrumb, scrubEvent } from "@climbos/errors";

type Sentry = typeof import("@sentry/nextjs");
let started: Promise<Sentry> | null = null;
const seen = new WeakSet<object>();
/** One broken page can fail many times a second. */
const MOST = 20;
let sent = 0;

function start(dsn: string): Promise<Sentry> {
  return (started ??= import("@sentry/nextjs").then((Sentry) => {
    Sentry.init({
      dsn,
      tunnel: "/api/errors",
      environment: process.env.CLIMBOS_ENV || "production",
      tracesSampleRate: 0,
      tracePropagationTargets: [],
      dataCollection: collectNothing,
      sendClientReports: false,
      // No sessions, replays or traces: only errors. This file listens for them itself, so Sentry must not listen as well.
      integrations: (all) => all.filter((i) => !["BrowserSession", "Replay", "BrowserTracing", "GlobalHandlers"].includes(i.name)),
      beforeSend: (event) => scrubEvent(event),
      beforeBreadcrumb: (b) => scrubBreadcrumb(b),
      initialScope: { tags: { app: "web" } },
    });
    return Sentry;
  }).catch((e: unknown) => { started = null; throw e; }));
}
/** Tells Sentry of an error, once. Never throws. */
export function tell(error: unknown): void {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN?.trim();
  if (!dsn || error == null || sent >= MOST) return;
  if (typeof error === "object") { if (seen.has(error)) return; seen.add(error); }
  sent++;
  void start(dsn).then((Sentry) => { Sentry.captureException(error); }).catch(() => {});
}
/** Hears what nothing else caught. */
export function listen(to: EventTarget): void {
  if (!process.env.NEXT_PUBLIC_SENTRY_DSN?.trim()) return;
  // A script of another site says only "Script error.", with nothing to act on.
  to.addEventListener("error", (e) => tell((e as ErrorEvent).error));
  to.addEventListener("unhandledrejection", (e) => tell((e as PromiseRejectionEvent).reason));
}
