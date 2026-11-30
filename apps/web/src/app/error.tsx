"use client";

import { ErrorView } from "@/components/error-view";

// The public site, sign-in, onboarding and the workspace list.
export default function PublicError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="flex min-h-dvh flex-col bg-shell">
      <ErrorView error={error} reset={reset} home="/" homeLabel="Go to the home page" />
    </main>
  );
}
