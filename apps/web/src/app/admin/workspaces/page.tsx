import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, EmptyState, Pill } from "@/components/ui";
import { IconArrowRight } from "@/components/icons";
import { listWorkspaces } from "@/lib/admin";
import { PAGE_SIZE } from "../constants";
import { cap, day, num } from "../format";
import { IconBuilding } from "../icons";
import { LoadError, PageHeader, PageSkeleton, Pager, SearchBox, pageNumber, param } from "../shell";

export const metadata: Metadata = { title: "Workspaces" };

type SP = Promise<Record<string, string | string[] | undefined>>;

export default function AdminWorkspaces({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <WorkspacesContent searchParams={searchParams} />
    </Suspense>
  );
}

async function WorkspacesContent({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const q = param(sp, "q");
  const page = pageNumber(sp);
  let rows;
  try {
    rows = await listWorkspaces(q, PAGE_SIZE, (page - 1) * PAGE_SIZE);
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const total = Number(rows[0]?.total ?? 0);

  return (
    <>
      <PageHeader title="Workspaces" subtitle="Open a workspace to change its plan, grant credits or suspend it." />
      <div className="flex flex-col gap-4 p-6">
        <SearchBox action="/admin/workspaces" q={q} placeholder="Search by name, address or member email" />
        <Card className="overflow-hidden">
          {rows.length === 0 ? (
            <EmptyState icon={<IconBuilding />} title={q ? "No workspace matches" : "No workspaces yet"} body={q ? "Try the workspace name, its web address or a member's email." : "Workspaces appear here when people finish onboarding."} />
          ) : (
            <ul className="[&>li:last-child>a]:border-b-0">
              {rows.map((w) => (
                <li key={w.id}>
                  <Link href={`/admin/workspaces/${w.id}`} className="group flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 hover:bg-hover">
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="flex items-center gap-2 truncate text-[13px] font-medium">
                        {w.name}
                        {w.suspended_at ? <Pill tone="bad">Suspended</Pill> : null}
                      </p>
                      <p className="truncate text-xs text-fg-3">
                        /{w.slug} · {w.owner_email ?? "No owner"} · Created {day(w.created_at)}
                      </p>
                    </div>
                    <Pill tone={w.plan === "free" ? "neutral" : "good"}>{cap(w.plan)}{w.plan_free_until ? ` free until ${day(w.plan_free_until)}` : ""}</Pill>
                    <span className="w-24 text-right text-xs tabular-nums text-fg-2">{num(w.member_count)} {Number(w.member_count) === 1 ? "member" : "members"}</span>
                    <span className="w-28 text-right text-xs tabular-nums text-fg-2">{num(w.credit_balance)} credits</span>
                    <IconArrowRight className="text-fg-3 transition-transform group-hover:translate-x-0.5 group-hover:text-fg" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Pager base="/admin/workspaces" params={q ? { q } : {}} page={page} pageSize={PAGE_SIZE} total={total} />
        </Card>
      </div>
    </>
  );
}
