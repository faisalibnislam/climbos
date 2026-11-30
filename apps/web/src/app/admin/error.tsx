"use client";

import { ErrorView } from "@/components/error-view";

// Inside the admin console's shell.
export default function AdminError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorView error={error} reset={reset} home="/admin" homeLabel="Back to the console" />;
}
