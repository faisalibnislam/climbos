import type { Instrumentation } from "next";

// Server and edge error tracking (GlitchTip, through the Sentry SDK). Off
// unless SENTRY_DSN is set; the SDK is only loaded when it is.
export async function register() {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return;
  const [Sentry, { sentryOptions }] = await Promise.all([import("@sentry/nextjs"), import("./lib/error-tracking")]);
  Sentry.init(sentryOptions(dsn, process.env.SENTRY_ENVIRONMENT ?? process.env.VERCEL_ENV));
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (!process.env.SENTRY_DSN) return;
  const Sentry = await import("@sentry/nextjs");
  Sentry.captureRequestError(error, request, context);
};
