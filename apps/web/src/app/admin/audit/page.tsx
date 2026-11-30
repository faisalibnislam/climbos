import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, EmptyState, Pill, Tooltip, buttonClass, inputClass } from "@/components/ui";
import { auditLog } from "@/lib/admin";
import { when } from "../format";
import { IconList } from "../icons";
import { LoadError, PageHeader, PageSkeleton, param } from "../shell";

export const metadata: Metadata = { title: "Audit log" };

type SP = Promise<Record<string, string | string[] | undefined>>;
const LIMIT = 50;

export default function AdminAudit({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AuditContent searchParams={searchParams} />
    </Suspense>
  );
}

function summary(details: Record<string, unknown>): string {
  return Object.entries(details)
    .filter(([, v]) => v !== null && v !== "" && v !== undefined)
    .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(" · ");
}

async function AuditContent({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const filters = { action: param(sp, "action", 80), workspace: param(sp, "workspace", 80), user: param(sp, "user", 200) };
  const beforeRaw = Number(param(sp, "before", 20));
  const before = Number.isInteger(beforeRaw) && beforeRaw > 0 ? beforeRaw : null;
  let rows;
  try {
    rows = await auditLog({ ...filters, before, limit: LIMIT });
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const kept = Object.fromEntries(Object.entries(filters).filter(([, v]) => v));
  const older = rows.length === LIMIT ? `/admin/audit?${new URLSearchParams({ ...kept, before: String(rows[rows.length - 1].id) })}` : null;
  const newest = `/admin/audit${Object.keys(kept).length ? `?${new URLSearchParams(kept)}` : ""}`;

  return (
    <>
      <PageHeader title="Audit log" subtitle="Everything people and staff did across climbOS, newest first." />
      <div className="flex flex-col gap-4 p-6">
        <form action="/admin/audit" className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-fg-2">Action starts with</span>
            <input name="action" defaultValue={filters.action} placeholder="admin." className={`${inputClass} w-44 font-mono`} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-fg-2">Workspace address</span>
            <input name="workspace" defaultValue={filters.workspace} placeholder="acme" className={`${inputClass} w-44`} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-fg-2">User email</span>
            <input name="user" defaultValue={filters.user} placeholder="sam@example.com" className={`${inputClass} w-56`} />
          </label>
          <button type="submit" className={buttonClass("secondary")}>Filter</button>
          {Object.keys(kept).length ? <Link href="/admin/audit" className={buttonClass("ghost")}>Clear</Link> : null}
        </form>
        <Card className="overflow-hidden">
          {rows.length === 0 ? (
            <EmptyState icon={<IconList />} title="Nothing found" body="No entries match these filters." />
          ) : (
            <ul>
              {rows.map((r) => (
                <li key={r.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 border-b border-line px-4 py-2.5 last:border-0 hover:bg-hover">
                  <span className="w-40 shrink-0 text-xs tabular-nums text-fg-2">{when(r.created_at)}</span>
                  <div className="min-w-0 flex-1 basis-64">
                    <p className="flex flex-wrap items-center gap-2 text-[13px]">
                      <span className="font-mono text-xs font-medium">{r.action}</span>
                      {r.platform ? <Pill tone="info">Staff</Pill> : null}
                      {r.workspace_slug ? (
                        <Link href={`/admin/workspaces/${r.workspace_id}`} className="text-xs text-fg-2 hover:text-fg hover:underline">/{r.workspace_slug}</Link>
                      ) : null}
                    </p>
                    {Object.keys(r.details ?? {}).length ? <Tooltip content={JSON.stringify(r.details)} className="block min-w-0 max-w-full"><p className="truncate text-xs text-fg-2">{summary(r.details)}</p></Tooltip> : null}
                  </div>
                  <span className="max-w-56 truncate text-xs text-fg-2">
                    {r.actor_email ? (
                      <Link href={`/admin/audit?${new URLSearchParams({ ...kept, user: r.actor_email })}`} className="hover:text-fg hover:underline">{r.actor_email}</Link>
                    ) : (
                      "System"
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {before || older ? (
            <div className="flex justify-end gap-2 border-t border-line px-4 py-3">
              {before ? <Link href={newest} className={buttonClass("secondary", "sm")}>Newest</Link> : null}
              {older ? <Link href={older} className={buttonClass("secondary", "sm")}>Older</Link> : null}
            </div>
          ) : null}
        </Card>
      </div>
    </>
  );
}
