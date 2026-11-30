import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { DataTable, DataTableToolbar, EmptyState, PageBody, PageHeader, Pill, type Column } from "@/components/ui";
import { IconUsers } from "@/components/icons";
import { listUsers, type AdminUser } from "@/lib/admin";
import { currentUser } from "@/lib/supabase/server";
import { setUserSuspended } from "@/app/admin-actions";
import { ActionForm } from "../action-form";
import { PAGE_SIZE } from "../constants";
import { cap, day, num } from "../format";
import { SearchBox } from "../search-box";
import { Avatar, Pager, Primary, TableSkeleton, pageNumber, param } from "../shell";

export const metadata: Metadata = { title: "Users" };

type SP = Promise<Record<string, string | string[] | undefined>>;

export default function AdminUsers({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHeader title="Users" description="Everyone who has signed in. Suspending someone locks them out of every workspace." />
      <PageBody>
        <Suspense fallback={<TableSkeleton />}>
          <UsersContent searchParams={searchParams} />
        </Suspense>
      </PageBody>
    </>
  );
}

const columns: Column<AdminUser>[] = [
  {
    key: "user",
    header: "Person",
    cell: (u) => (
      <Primary
        lead={<Avatar name={u.full_name ?? u.email} />}
        sub={u.full_name ? u.email : undefined}
        tags={
          <>
            {u.admin_role ? <Pill tone={u.admin_role === "member" ? "neutral" : "info"}>{u.admin_role === "owner" ? "Owner" : u.admin_role === "admin" ? "Admin" : "Member"}</Pill> : null}
            {u.suspended_at ? <Pill tone="bad">Suspended</Pill> : null}
          </>
        }
      >
        {u.full_name ?? u.email}
      </Primary>
    ),
  },
  {
    key: "workspaces",
    header: "Workspaces",
    priority: 2,
    cell: (u) =>
      u.workspaces.length ? (
        <span className="flex max-w-80 flex-wrap gap-1">
          {u.workspaces.map((w) => (
            <Link
              key={w.id}
              href={`/admin/workspaces/${w.id}`}
              className="inline-flex h-6 items-center gap-1 rounded-chip border border-line-2 px-1.5 text-meta text-fg hover:border-line-3 hover:bg-hover"
            >
              {w.name}
              <span className="text-fg-2">{cap(w.role)}</span>
            </Link>
          ))}
        </span>
      ) : null,
  },
  { key: "joined", header: "Joined", priority: 3, cell: (u) => day(u.created_at) },
  { key: "seen", header: "Last seen", priority: 2, cell: (u) => (u.last_seen_at ? day(u.last_seen_at) : <span className="text-fg-2">Not yet</span>) },
];

async function UsersContent({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const q = param(sp, "q");
  const page = pageNumber(sp);
  // A failure throws to admin/error.tsx.
  const [rows, me] = await Promise.all([listUsers(q, PAGE_SIZE, (page - 1) * PAGE_SIZE), currentUser()]);
  const total = Number(rows[0]?.total ?? 0);

  return (
    <>
      <DataTableToolbar search={<SearchBox q={q} placeholder="Email or name" label="Search users" />} />
      <DataTable
        dense
        caption="Users"
        columns={columns}
        rows={rows}
        rowKey={(u) => u.id}
        count={total ? `${num(total)} ${total === 1 ? "person" : "people"}` : undefined}
        actions={(u) =>
          u.id === me?.id && !u.suspended_at ? (
            <span className="whitespace-nowrap text-meta text-fg-2">You</span>
          ) : (
            <ActionForm
              action={setUserSuspended}
              inline
              size="sm"
              variant={u.suspended_at ? "secondary" : "danger"}
              submit={u.suspended_at ? "Restore" : "Suspend"}
              pending={u.suspended_at ? "Restoring…" : "Suspending…"}
              confirm={u.suspended_at ? undefined : `Suspend ${u.email}? They lose access to every workspace until you restore them.`}
            >
              <input type="hidden" name="id" value={u.id} />
              <input type="hidden" name="suspend" value={u.suspended_at ? "false" : "true"} />
            </ActionForm>
          )
        }
        empty={
          <EmptyState
            kind={q ? "no-results" : "first-run"}
            icon={<IconUsers />}
            title={q ? "No one matches" : "No users yet"}
            body={q ? "Try part of an email address or a name." : "People appear here once they sign in."}
          />
        }
        footer={<Pager base="/admin/users" params={q ? { q } : {}} page={page} pageSize={PAGE_SIZE} total={total} />}
      />
    </>
  );
}
