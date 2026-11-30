"use client";

import { lazy, Suspense } from "react";

// Loaded only when something fails: error boundaries sit in every route's first load.
const ErrorView = lazy(() => import("@/components/error-view").then((m) => ({ default: m.ErrorView })));

// Inside the admin console's shell.
export default function AdminError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <Suspense fallback={null}><ErrorView error={error} reset={reset} home="/admin" homeLabel="Back to the console" /></Suspense>;
}
