"use client";

import { useParams } from "next/navigation";
import { ErrorView } from "@/components/error-view";

// Inside the workspace shell: the sidebar stays, only the content shows the error.
export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const params = useParams<{ slug?: string }>();
  const slug = typeof params?.slug === "string" ? params.slug : null;
  return <ErrorView error={error} reset={reset} home={slug ? `/app/${encodeURIComponent(slug)}` : "/workspaces"} homeLabel="Back to overview" />;
}
