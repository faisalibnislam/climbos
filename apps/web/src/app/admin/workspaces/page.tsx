import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { DataTable, DataTableToolbar, EmptyState, PageBody, PageHeader, Pill, type Column } from "@/components/ui";
import { IconArrowRight, IconBuilding } from "@/components/icons";
import { listWorkspaces, type AdminWorkspace } from "@/lib/admin";
import { PAGE_SIZE } from "../constants";
import { cap, day, num } from "../format";
import { SearchBox } from "../search-box";
import { Pager, Primary, TableSkeleton, pageNumber, param } from "../shell";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { Tooltip } from "@/components/ui/tooltip";

export const metadata: Metadata = { title: "Workspaces" };

type SP = Promise<Record<string, string | string[] | undefined>>;

export default function AdminWorkspaces({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHeader
        title="Workspaces"
        description={CLIMBOS_LOCAL ? "Open a workspace to see its members, keys, AI and sending, or to suspend it." : "Open a workspace to change its plan, grant credits or suspend it."}
      />
      <PageBody>
        <Suspense fallback={<TableSkeleton />}>
          <WorkspacesContent searchParams={searchParams} />
        </Suspense>
      </PageBody>
    </>
  );
}

type Row = AdminWorkspace;

const allColumns: Column<Row>[] = [
  {
    key: "name",
    header: "Workspace",
    cell: (w) => (
      <Link href={`/admin/workspaces/${w.id}`} className="block min-w-0 hover:underline">
        <Primary sub={`/${w.slug}`} tags={w.suspended_at ? <Pill tone="bad">Suspended</Pill> : null}>
          {w.name}
        </Primary>
      </Link>
    ),
  },
  { key: "owner", header: "Owner", priority: 2, cell: (w) => (w.owner_email ? <span className="block max-w-56 truncate">{w.owner_email}</span> : null) },
  {
    key: "plan",
    header: "Plan",
    cell: (w) => (
      <span className="flex flex-col items-start gap-0.5">
        <Pill tone={w.plan === "free" ? "neutral" : "good"}>{cap(w.plan)}</Pill>
        {w.plan_free_until ? <span className="text-meta text-fg-2">Free until {day(w.plan_free_until)}</span> : null}
      </span>
    ),
  },
  { key: "members", header: "Members", priority: 3, align: "right", cell: (w) => num(w.member_count) },
  { key: "credits", header: "Credits", priority: 2, align: "right", cell: (w) => num(w.credit_balance) },
  { key: "created", header: "Created", priority: 3, cell: (w) => day(w.created_at) },
];

// Plans and credits are climbos.app's; the Mac app is the team's own (docs/ux-audit.md, decision 5).
const columns = CLIMBOS_LOCAL ? allColumns.filter((c) => c.key !== "plan" && c.key !== "credits") : allColumns;

async function WorkspacesContent({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const q = param(sp, "q");
  const page = pageNumber(sp);
  const rows = await listWorkspaces(q, PAGE_SIZE, (page - 1) * PAGE_SIZE);
  const total = Number(rows[0]?.total ?? 0);

  return (
    <>
      <DataTableToolbar search={<SearchBox q={q} placeholder="Name, address or member email" label="Search workspaces" />} />
      <DataTable
        dense
        caption="Workspaces"
        columns={columns}
        rows={rows}
        rowKey={(w) => w.id}
        count={total ? `${num(total)} ${total === 1 ? "workspace" : "workspaces"}` : undefined}
        actions={(w) => (
          <Tooltip content={`Open ${w.name}`}>
            <Link href={`/admin/workspaces/${w.id}`} aria-label={`Open ${w.name}`} className="inline-grid size-8 place-items-center rounded-control text-fg-3 hover:bg-hover hover:text-fg">
              <IconArrowRight />
            </Link>
          </Tooltip>
        )}
        empty={
          <EmptyState
            kind={q ? "no-results" : "first-run"}
            icon={<IconBuilding />}
            title={q ? "No workspace matches" : "No workspaces yet"}
            body={q ? "Try the workspace name, its web address or a member's email." : "Workspaces appear here when people finish onboarding."}
          />
        }
        footer={<Pager base="/admin/workspaces" params={q ? { q } : {}} page={page} pageSize={PAGE_SIZE} total={total} />}
      />
    </>
  );
}
