"use client";

import { useParams } from "next/navigation";
import dynamic from "next/dynamic";

// Loaded only when something fails: error boundaries sit in every route's first load.
const ErrorView = dynamic(() => import("@/components/error-view").then((m) => m.ErrorView));

// Inside the workspace shell: the sidebar stays, only the content shows the error.
export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const params = useParams<{ slug?: string }>();
  const slug = typeof params?.slug === "string" ? params.slug : null;
  return <ErrorView error={error} reset={reset} home={slug ? `/app/${encodeURIComponent(slug)}` : "/workspaces"} homeLabel="Back to overview" />;
}
