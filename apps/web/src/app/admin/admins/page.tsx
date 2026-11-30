import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { PageSkeleton } from "@/components/ui";
import { myWorkspaces } from "@/lib/workspaces";

export const metadata: Metadata = { title: "Team" };

// Admins are part of the team now (one role each: Owner, Admin, Member;
// migration 20261201060000). People and roles are managed in Settings › Team.
export default function AdminTeam() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ToTeam />
    </Suspense>
  );
}

async function ToTeam() {
  const [first] = await myWorkspaces();
  if (first) redirect(`/app/${first.slug}/settings/team`);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-20 text-center">
      <h1 className="text-page-title">Team</h1>
      <p className="max-w-[48ch] text-body text-fg-2">People and roles are managed in Settings › Team. Create a workspace first, then open its settings.</p>
    </div>
  );
}
