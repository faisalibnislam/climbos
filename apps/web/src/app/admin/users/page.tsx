import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, EmptyState, Pill } from "@/components/ui";
import { IconUsers } from "@/components/icons";
import { listUsers } from "@/lib/admin";
import { currentUser } from "@/lib/supabase/server";
import { setUserSuspended } from "@/app/admin-actions";
import { ActionForm } from "../action-form";
import { PAGE_SIZE } from "../constants";
import { cap, day } from "../format";
import { Avatar, LoadError, PageHeader, PageSkeleton, Pager, SearchBox, pageNumber, param } from "../shell";

export const metadata: Metadata = { title: "Users" };

type SP = Promise<Record<string, string | string[] | undefined>>;

export default function AdminUsers({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <UsersContent searchParams={searchParams} />
    </Suspense>
  );
}

async function UsersContent({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const q = param(sp, "q");
  const page = pageNumber(sp);
  let rows;
  let meId: string | null = null;
  try {
    const [list, me] = await Promise.all([listUsers(q, PAGE_SIZE, (page - 1) * PAGE_SIZE), currentUser()]);
    rows = list;
    meId = me?.id ?? null;
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const total = Number(rows[0]?.total ?? 0);

  return (
    <>
      <PageHeader title="Users" subtitle="Everyone who has signed up. Suspending someone removes their access to every workspace." />
      <div className="flex flex-col gap-4 p-6">
        <SearchBox action="/admin/users" q={q} placeholder="Search by email or name" />
        <Card className="overflow-hidden">
          {rows.length === 0 ? (
            <EmptyState icon={<IconUsers />} title={q ? "No one matches" : "No users yet"} body={q ? "Try part of an email address or a name." : "People appear here when they sign up."} />
          ) : (
            <ul>
              {rows.map((u) => (
                <li key={u.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                  <Avatar name={u.full_name ?? u.email} />
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="flex items-center gap-2 truncate text-[13px] font-medium">
                      {u.full_name ?? u.email}
                      {u.admin_role ? <Pill tone="info">Staff · {cap(u.admin_role)}</Pill> : null}
                      {u.suspended_at ? <Pill tone="bad">Suspended</Pill> : null}
                    </p>
                    <p className="truncate text-xs text-fg-2">
                      {u.email} · Joined {day(u.created_at)} · {u.last_seen_at ? `Last seen ${day(u.last_seen_at)}` : "Not seen yet"}
                    </p>
                  </div>
                  <div className="flex min-w-0 basis-64 flex-wrap gap-1">
                    {u.workspaces.length === 0 ? <span className="text-xs text-fg-2">No workspaces</span> : null}
                    {u.workspaces.map((w) => (
                      <Link
                        key={w.id}
                        href={`/admin/workspaces/${w.id}`}
                        className="inline-flex h-6 items-center gap-1 rounded-md border border-line px-2 text-xs text-fg-2 hover:border-line-3 hover:bg-surface hover:text-fg"
                        title={`${w.name} (${w.role})`}
                      >
                        {w.slug} <span className="text-fg-2">· {w.role}</span>
                      </Link>
                    ))}
                  </div>
                  {u.id === meId && !u.suspended_at ? (
                    <span className="text-xs text-fg-2">This is you</span>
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
                  )}
                </li>
              ))}
            </ul>
          )}
          <Pager base="/admin/users" params={q ? { q } : {}} page={page} pageSize={PAGE_SIZE} total={total} />
        </Card>
      </div>
    </>
  );
}
