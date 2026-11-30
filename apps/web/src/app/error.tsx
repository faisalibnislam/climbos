"use client";

import dynamic from "next/dynamic";

// Loaded only when something fails: error boundaries sit in every route's first load.
const ErrorView = dynamic(() => import("@/components/error-view").then((m) => m.ErrorView));

// The public site, sign-in, onboarding and the workspace list.
export default function PublicError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="flex min-h-dvh flex-col bg-shell">
      <ErrorView error={error} reset={reset} home="/" homeLabel="Go to the home page" />
    </main>
  );
}
