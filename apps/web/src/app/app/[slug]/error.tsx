"use client";

import { useParams } from "next/navigation";
import { lazy, Suspense } from "react";

// Loaded only when something fails: error boundaries sit in every route's first load.
const ErrorView = lazy(() => import("@/components/error-view").then((m) => ({ default: m.ErrorView })));

// Inside the workspace shell: the sidebar stays, only the content shows the error.
export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const params = useParams<{ slug?: string }>();
  const slug = typeof params?.slug === "string" ? params.slug : null;
  return <Suspense fallback={null}><ErrorView error={error} reset={reset} home={slug ? `/app/${encodeURIComponent(slug)}` : "/workspaces"} homeLabel="Back to overview" /></Suspense>;
}
