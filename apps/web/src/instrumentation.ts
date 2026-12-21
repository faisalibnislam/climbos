// Error tracking on the web server. Off, with Sentry never loaded, until SENTRY_DSN is set.
// Everything sent is scrubbed of personal data first: see packages/errors.
import { collectNothing, scrubBreadcrumb, scrubEvent } from "@climbos/errors";

const dsn = () => process.env.SENTRY_DSN?.trim();

export async function register() {
  const to = dsn();
  if (!to || process.env.NEXT_RUNTIME !== "nodejs") return;
  const Sentry = await import("@sentry/nextjs");
  Sentry.init({
    dsn: to,
    environment: process.env.CLIMBOS_ENV || "production",
    dataCollection: collectNothing,
    tracesSampleRate: 0,
    tracePropagationTargets: [],
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (b) => scrubBreadcrumb(b),
    initialScope: { tags: { app: "web" } },
  });
}

type RequestError = typeof import("@sentry/nextjs").captureRequestError;
/** A server error Next caught while answering a page or route. */
export async function onRequestError(...a: Parameters<RequestError>) {
  if (!dsn()) return;
  (await import("@sentry/nextjs")).captureRequestError(...a);
}
