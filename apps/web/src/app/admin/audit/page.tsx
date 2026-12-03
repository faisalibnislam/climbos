import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { Suspense } from "react";
import { DataTable, EmptyState, PageBody, PageHeader, Pill, Tooltip, buttonClass, inputClass, type Column } from "@/components/ui";
import { auditLog, type AuditRow } from "@/lib/admin";
import { actionText, detailsText } from "@/lib/audit-text";
import { when } from "../format";
import { TableSkeleton, param } from "../shell";
import { IconList } from "@/components/icons";

export const metadata: Metadata = { title: "Audit log" };

type SP = Promise<Record<string, string | string[] | undefined>>;
const LIMIT = 50;

export default function AdminAudit({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHeader title="Audit log" description="Everything your team and the assistant did in climbOS, newest first." />
      <PageBody>
        <Suspense fallback={<TableSkeleton />}>
          <AuditContent searchParams={searchParams} />
        </Suspense>
      </PageBody>
    </>
  );
}

/** The details in words, leaving out empty ones (lib/audit-text.ts). */
function summary(details: Record<string, unknown>): string {
  return detailsText(Object.fromEntries(Object.entries(details).filter(([, v]) => v !== null && v !== "" && v !== undefined)), 12);
}

async function AuditContent({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const filters = { action: param(sp, "action", 80), workspace: param(sp, "workspace", 80), user: param(sp, "user", 200) };
  const beforeRaw = Number(param(sp, "before", 20));
  const before = Number.isInteger(beforeRaw) && beforeRaw > 0 ? beforeRaw : null;
  // A failure throws to admin/error.tsx.
  const rows = await auditLog({ ...filters, before, limit: LIMIT });
  const kept = Object.fromEntries(Object.entries(filters).filter(([, v]) => v));
  const filtered = Object.keys(kept).length > 0;
  const older = rows.length === LIMIT ? `/admin/audit?${new URLSearchParams({ ...kept, before: String(rows[rows.length - 1].id) })}` : null;
  const newest = `/admin/audit${filtered ? `?${new URLSearchParams(kept)}` : ""}`;

  const columns: Column<AuditRow>[] = [
    {
      key: "action",
      header: "What happened",
      cell: (r) => (
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{actionText(r.action)}</span>
            {r.platform ? <Pill tone="info">Admin area</Pill> : null}
            {r.workspace_slug ? (
              <Link href={`/admin/workspaces/${r.workspace_id}`} className="text-meta font-normal text-fg-2 hover:text-fg hover:underline">
                /{r.workspace_slug}
              </Link>
            ) : null}
          </span>
          {Object.keys(r.details ?? {}).length ? (
            <Tooltip content={`${r.action} · ${summary(r.details)}`} className="block min-w-0 max-w-[60ch]">
              <span className="block truncate text-meta font-normal text-fg-2">{summary(r.details)}</span>
            </Tooltip>
          ) : null}
        </span>
      ),
    },
    {
      key: "who",
      header: "Who",
      priority: 2,
      cell: (r) =>
        r.actor_email ? (
          <Link href={`/admin/audit?${new URLSearchParams({ ...kept, user: r.actor_email })}`} className="block max-w-56 truncate hover:underline">
            {r.actor_email}
            {/* Actions the assistant took for the person (assistant_record_action). */}
            {(r.details as { via?: unknown } | null)?.via === "assistant" ? <span className="text-fg-2"> via assistant</span> : null}
          </Link>
        ) : (
          <span className="text-fg-2">System</span>
        ),
    },
    { key: "when", header: "When", cell: (r) => <span className="tnum whitespace-nowrap">{when(r.created_at)}</span> },
  ];

  return (
    <>
      {/* next/form: filtering moves within the window (a plain GET form reloaded the whole app). */}
      <Form action="/admin/audit" className="flex flex-wrap items-end gap-2" role="search" aria-label="Filter the audit log">
        <label className="flex flex-col gap-1.5">
          <span className="text-ui font-medium">Action starts with</span>
          <input name="action" defaultValue={filters.action} placeholder="admin." className={`${inputClass} w-44 font-mono`} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-ui font-medium">Workspace address</span>
          <input name="workspace" defaultValue={filters.workspace} placeholder="acme" className={`${inputClass} w-44`} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-ui font-medium">User email</span>
          <input name="user" defaultValue={filters.user} placeholder="sam@example.com" className={`${inputClass} w-56`} />
        </label>
        <button type="submit" className={buttonClass("secondary")}>
          Filter
        </button>
        {filtered ? (
          <Link href="/admin/audit" className={buttonClass("ghost")}>
            Clear filters
          </Link>
        ) : null}
      </Form>
      <DataTable
        dense
        caption="Audit log"
        columns={columns}
        rows={rows}
        rowKey={(r) => String(r.id)}
        empty={
          <EmptyState
            kind={filtered ? "no-results" : "first-run"}
            icon={<IconList />}
            title={filtered ? "No entries match these filters" : "Nothing logged yet"}
            action={filtered ? <Link href="/admin/audit" className={buttonClass("secondary")}>Clear filters</Link> : undefined}
          />
        }
        footer={
          before || older ? (
            <>
              {before ? (
                <Link href={newest} className={buttonClass("secondary", "sm")}>
                  Newest
                </Link>
              ) : null}
              {older ? (
                <Link href={older} className={buttonClass("secondary", "sm")}>
                  Older
                </Link>
              ) : null}
            </>
          ) : undefined
        }
      />
    </>
  );
}
