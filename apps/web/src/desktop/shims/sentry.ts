// @sentry/nextjs in the desktop bundle: Sentry's browser SDK (stage 5), with
// the same settings and scrubbing as the web app (lib/error-tracking.ts). Off
// unless NEXT_PUBLIC_SENTRY_DSN was set at build time (apps/mac/scripts/
// build-web.mjs passes the Mac build's); the SDK then loads after the first
// paint and errors caught before it arrive are sent once it has. The page's
// Content Security Policy allows connections to the DSN's host only
// (apps/mac/src/engine/local-supabase/static-ui.ts).
import type * as SentryBrowser from "@sentry/browser";

type Sentry = typeof SentryBrowser;
type Scope = { setTag: (k: string, v: string) => void; setExtra: (k: string, v: unknown) => void; setContext: (k: string, v: Record<string, unknown> | null) => void };

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
let sdk: Sentry | null = null;
const early: ((s: Sentry) => void)[] = [];

if (dsn && typeof window !== "undefined") {
  void Promise.all([import("@sentry/browser"), import("@/lib/error-tracking")])
    .then(([S, { sentryOptions }]) => {
      // No session tracking (privacy); errors only, as on the web.
      S.init({ ...sentryOptions(dsn, process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT), integrations: (defaults: { name: string }[]) => defaults.filter((i) => i.name !== "BrowserSession") } as Parameters<Sentry["init"]>[0]);
      S.setTag("runtime", "desktop");
      sdk = S;
      for (const f of early.splice(0)) f(S);
    })
    .catch((e: unknown) => console.warn("[climbOS] error tracking didn't load", e));
}

/** Runs now when the SDK is loaded, else once it is (only when a DSN is set). */
function withSdk(f: (s: Sentry) => void): void {
  if (sdk) f(sdk);
  else if (dsn) early.push(f);
}

export function captureException(error: unknown): string {
  console.error("[climbOS]", error);
  withSdk((s) => void s.captureException(error));
  return "";
}
export function captureMessage(message: string): string {
  console.warn("[climbOS]", message);
  withSdk((s) => void s.captureMessage(message));
  return "";
}
export function setUser(user: { id?: string } | null): void {
  // Identified by id only (lib/error-tracking.ts scrubs anything else).
  withSdk((s) => s.setUser(user?.id ? { id: user.id } : null));
}
export function setTag(key: string, value: string): void {
  withSdk((s) => s.setTag(key, value));
}
export function setContext(name: string, context: Record<string, unknown> | null): void {
  withSdk((s) => s.setContext(name, context));
}
export function addBreadcrumb(b: Parameters<Sentry["addBreadcrumb"]>[0]): void {
  withSdk((s) => s.addBreadcrumb(b));
}
export function init(): void {}
export function withScope(fn: (scope: Scope) => void): void {
  if (!sdk) {
    fn({ setTag() {}, setExtra() {}, setContext() {} });
    return;
  }
  sdk.withScope((scope) => fn(scope as unknown as Scope));
}
export const captureRouterTransitionStart = () => {};
