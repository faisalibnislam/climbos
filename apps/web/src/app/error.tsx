"use client";

import { lazy, Suspense } from "react";

// Loaded only when something fails: error boundaries sit in every route's first load.
const ErrorView = lazy(() => import("@/components/error-view").then((m) => ({ default: m.ErrorView })));

// The public site, sign-in, onboarding and the workspace list.
export default function PublicError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="flex min-h-dvh flex-col bg-shell">
      <Suspense fallback={null}><ErrorView error={error} reset={reset} home="/" homeLabel="Go to the home page" /></Suspense>
    </main>
  );
}
