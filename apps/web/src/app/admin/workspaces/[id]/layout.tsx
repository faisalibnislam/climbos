import Link from "next/link";
import { Suspense } from "react";
import { Pill } from "@/components/ui";
import { getWorkspace } from "@/lib/admin";
import { day } from "../../format";
import { IconChevronLeft } from "../../icons";
import { PageHeader } from "../../shell";
import { WorkspaceTabs } from "./tabs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  const { id } = await params;
  const back = (
    <Link href="/admin/workspaces" className="inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-[13px] text-fg-2 hover:bg-hover hover:text-fg">
      <IconChevronLeft /> All workspaces
    </Link>
  );
  if (!UUID.test(id)) return <PageHeader title="Workspace" actions={back} />;
  const w = await getWorkspace(id).catch(() => null);
  if (!w) return <PageHeader title="Workspace" actions={back} />;
  return (
    <>
      <PageHeader
        title={w.name}
        subtitle={`/${w.slug} · Created ${day(w.created_at)}`}
        actions={
          <div className="flex items-center gap-2">
            {w.suspended_at ? <Pill tone="bad">Suspended {day(w.suspended_at)}</Pill> : <Pill tone="good">Active</Pill>}
            {back}
          </div>
        }
      />
      <WorkspaceTabs id={id} />
    </>
  );
}

function HeaderSkeleton() {
  return (
    <div className="flex flex-col gap-3 border-b border-line px-6 pb-4 pt-6" aria-hidden="true">
      <div className="h-6 w-48 skeleton motion-loop rounded-md bg-hover" />
      <div className="h-4 w-32 skeleton motion-loop rounded-md bg-hover" />
    </div>
  );
}
