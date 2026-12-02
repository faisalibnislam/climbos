import { Suspense } from "react";
import { PageHeader, Pill, Skeleton } from "@/components/ui";
import { getWorkspace } from "@/lib/admin";
import { day } from "../../format";
import { orNotFound, workspaceId } from "../../shell";
import { WorkspaceTabs } from "./tabs";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";

const CRUMB = [{ label: "Workspaces", href: "/admin/workspaces" }];

// One workspace in the staff console: a header, then tabs for the account
// (overview) and everything technical staff set up on the customer's behalf.
export default function AdminWorkspaceLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  return (
    <>
      <Suspense fallback={<HeaderSkeleton />}>
        <Header params={params} />
      </Suspense>
      {children}
    </>
  );
}

async function Header({ params }: { params: Promise<{ id: string }> }) {
  const id = workspaceId((await params).id);
  // Missing (or not visible): the not-found page. A real failure goes to admin/error.tsx.
  const w = await orNotFound(getWorkspace(id));
  return (
    <PageHeader
      breadcrumb={CRUMB}
      title={w.name}
      tags={w.suspended_at ? <Pill tone="bad">Suspended {day(w.suspended_at)}</Pill> : <Pill tone="good">Active</Pill>}
      // The Mac app has no climbos.app address for a workspace (docs/ux-audit.md, finding 29).
      description={`${CLIMBOS_LOCAL ? "" : "climbos.app"}/app/${w.slug}, created ${day(w.created_at)}`}
      tabs={<WorkspaceTabs id={id} />}
    />
  );
}

function HeaderSkeleton() {
  return (
    <div className="flex flex-col gap-2 border-b border-line px-gutter pb-4 pt-6" aria-hidden="true">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-7 w-56" />
      <Skeleton className="h-4 w-48" />
    </div>
  );
}
