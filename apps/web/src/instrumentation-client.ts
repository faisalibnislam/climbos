// Error tracking in the browser. Off, with Sentry never loaded, until NEXT_PUBLIC_SENTRY_DSN is set at build time.
// Reports go to climbOS's own /api/errors, which scrubs them again, so the page only ever talks to climbOS.
import { collectNothing, scrubBreadcrumb, scrubEvent } from "@climbos/errors";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN?.trim();
if (dsn) {
  void import("@sentry/nextjs").then((Sentry) => {
    Sentry.init({
      dsn,
      tunnel: "/api/errors",
      environment: process.env.CLIMBOS_ENV || "production",
      tracesSampleRate: 0,
      tracePropagationTargets: [],
      dataCollection: collectNothing,
      sendClientReports: false,
      // No sessions, replays or traces: only errors.
      integrations: (all) => all.filter((i) => !["BrowserSession", "Replay", "BrowserTracing"].includes(i.name)),
      beforeSend: (event) => scrubEvent(event),
      beforeBreadcrumb: (b) => scrubBreadcrumb(b),
      initialScope: { tags: { app: "web" } },
    });
  });
}
