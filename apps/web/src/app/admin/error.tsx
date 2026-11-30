"use client";

import dynamic from "next/dynamic";

// Loaded only when something fails: error boundaries sit in every route's first load.
const ErrorView = dynamic(() => import("@/components/error-view").then((m) => m.ErrorView));

// Inside the admin console's shell.
export default function AdminError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorView error={error} reset={reset} home="/admin" homeLabel="Back to the console" />;
}
