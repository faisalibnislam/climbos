"use client";

import { useParams } from "next/navigation";
import { ButtonLink } from "@/components/ui";
import { IconSearch } from "@/components/icons";

// Shown inside the workspace shell, so the sidebar stays put and the way back is one click.
export default function WorkspaceNotFound() {
  const params = useParams<{ slug?: string }>();
  const slug = typeof params?.slug === "string" ? params.slug : null;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-20 text-center">
      <title>Not found · climbOS</title>
      <div className="mb-1 grid size-10 place-items-center rounded-lg border border-line bg-surface-2 text-fg-3">
        <IconSearch />
      </div>
      <h1 className="text-xl tracking-tight">This page isn&apos;t here</h1>
      <p className="max-w-sm text-[13px] text-fg-2">
        It may have been deleted, or the link is from another workspace. Head back to your overview, or pick a workspace.
      </p>
      <div className="mt-1 flex flex-wrap justify-center gap-2">
        {slug ? <ButtonLink href={`/app/${encodeURIComponent(slug)}`}>Back to overview</ButtonLink> : null}
        <ButtonLink href="/workspaces" variant="secondary">All workspaces</ButtonLink>
      </div>
    </div>
  );
}
