// Browser error tracking (GlitchTip, through the Sentry SDK). Off unless
// NEXT_PUBLIC_SENTRY_DSN is set at build time; the SDK is then loaded after
// the page starts, so it never delays the first paint.
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  void Promise.all([import("@sentry/nextjs"), import("./lib/error-tracking")])
    .then(([Sentry, { sentryOptions }]) => {
      Sentry.init(sentryOptions(dsn, process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT ?? process.env.NEXT_PUBLIC_VERCEL_ENV));
    })
    .catch(() => {});
}
