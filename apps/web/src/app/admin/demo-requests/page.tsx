import type { Metadata } from "next";
import { Suspense } from "react";
import { DataTable, EmptyState, Field, PageBody, PageHeader, Pill, Section, SegmentedLinks, inputClass, type Column } from "@/components/ui";
import { IconMail, IconUsers } from "@/components/icons";
import { listAllowedSignups, listDemoRequests, type AllowedSignup, type DemoRequest, type DemoStatus } from "@/lib/admin";
import { allowSignup, handleDemoRequest, removeAllowedSignup } from "@/app/admin-actions";
import { ActionForm } from "../action-form";
import { PAGE_SIZE } from "../constants";
import { day, num } from "../format";
import { Pager, Primary, TableSkeleton, pageNumber, param } from "../shell";

export const metadata: Metadata = { title: "Demo requests" };

type SP = Promise<Record<string, string | string[] | undefined>>;

const FILTERS: { id: DemoStatus | "all"; label: string }[] = [
  { id: "new", label: "New" },
  { id: "approved", label: "Approved" },
  { id: "declined", label: "Declined" },
  { id: "all", label: "All" },
];

const STATUS = { new: { tone: "info", label: "New" }, approved: { tone: "good", label: "Approved" }, declined: { tone: "neutral", label: "Declined" } } as const;

export default function DemoRequests({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHeader title="Demo requests" description="Approving a request lets that email sign in with Google. Email them yourself to set up a time." />
      <PageBody>
        <Suspense fallback={<TableSkeleton />}>
          <DemoContent searchParams={searchParams} />
        </Suspense>
      </PageBody>
    </>
  );
}

const site = (w: string) => (/^https?:\/\//i.test(w) ? w : `https://${w}`);

const requestColumns: Column<DemoRequest>[] = [
  {
    key: "who",
    header: "Request",
    cell: (r) => (
      <span className="flex min-w-0 max-w-[56ch] flex-col gap-0.5">
        <Primary sub={r.company ?? undefined} tags={r.has_account ? <Pill tone="good">Has an account</Pill> : null}>
          {r.name}
        </Primary>
        {r.message ? <span className="line-clamp-3 whitespace-pre-line text-meta font-normal text-fg-2">{r.message}</span> : null}
      </span>
    ),
  },
  {
    key: "contact",
    header: "Contact",
    cell: (r) => (
      <span className="flex min-w-0 flex-col">
        <a href={`mailto:${r.email}`} className="truncate hover:underline">
          {r.email}
        </a>
        {r.website ? (
          <a href={site(r.website)} target="_blank" rel="noopener noreferrer nofollow" className="truncate text-meta text-fg-2 hover:text-fg hover:underline">
            {r.website.replace(/^https?:\/\//i, "").replace(/\/$/, "")}
          </a>
        ) : null}
      </span>
    ),
  },
  {
    key: "status",
    header: "Status",
    priority: 2,
    cell: (r) => (
      <span className="flex flex-col items-start gap-0.5">
        <Pill tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Pill>
        {r.handled_at ? (
          <span className="text-meta text-fg-2">
            {day(r.handled_at)}
            {r.handled_by_email ? `, ${r.handled_by_email}` : ""}
          </span>
        ) : null}
      </span>
    ),
  },
  { key: "asked", header: "Asked", priority: 3, cell: (r) => day(r.updated_at) },
];

const allowedColumns: Column<AllowedSignup>[] = [
  {
    key: "email",
    header: "Email",
    cell: (a) => (
      <Primary sub={a.note ?? undefined} tags={a.has_account ? <Pill tone="good">Signed in</Pill> : <Pill>Not signed in yet</Pill>}>
        {a.email}
      </Primary>
    ),
  },
  { key: "added", header: "Added", priority: 2, cell: (a) => `${day(a.created_at)}${a.added_by_email ? `, ${a.added_by_email}` : ""}` },
];

async function DemoContent({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const raw = param(sp, "status", 10) || "new";
  const filter = FILTERS.some((f) => f.id === raw) ? (raw as DemoStatus | "all") : "new";
  const page = pageNumber(sp);
  // A failure throws to admin/error.tsx.
  const [rows, allowed] = await Promise.all([listDemoRequests(filter === "all" ? null : filter, PAGE_SIZE, (page - 1) * PAGE_SIZE), listAllowedSignups()]);
  const total = Number(rows[0]?.total ?? 0);

  return (
    <>
      <Section>
        <SegmentedLinks
          aria-label="Show requests"
          items={FILTERS.map((f) => ({ href: f.id === "new" ? "/admin/demo-requests" : `/admin/demo-requests?status=${f.id}`, label: f.label, active: f.id === filter }))}
        />
        <DataTable
          dense
          caption="Demo requests"
          columns={requestColumns}
          rows={rows}
          rowKey={(r) => r.id}
          count={total ? `${num(total)} ${total === 1 ? "request" : "requests"}` : undefined}
          actions={(r) =>
            r.status === "new" ? (
              <span className="flex justify-end gap-2">
                <ActionForm action={handleDemoRequest} submit="Approve" pending="Approving…" size="sm" inline>
                  <input type="hidden" name="id" value={r.id} />
                  <input type="hidden" name="approve" value="true" />
                </ActionForm>
                <ActionForm action={handleDemoRequest} submit="Decline" pending="Declining…" size="sm" variant="secondary" inline confirm={`Decline ${r.email}?`}>
                  <input type="hidden" name="id" value={r.id} />
                  <input type="hidden" name="approve" value="false" />
                </ActionForm>
              </span>
            ) : null
          }
          empty={
            <EmptyState
              kind={filter === "new" ? "all-done" : "no-results"}
              icon={<IconMail />}
              title={filter === "new" ? "No new requests" : "Nothing here"}
              body={filter === "new" ? "New requests from climbos.app/demo show up here." : "Try another filter."}
            />
          }
          footer={<Pager base="/admin/demo-requests" params={filter === "new" ? {} : { status: filter }} page={page} pageSize={PAGE_SIZE} total={total} />}
        />
      </Section>

      <Section title="Allowed emails" description="These people can sign in with Google without a request. Workspace invitees don't need to be here.">
        <div className="max-w-form rounded-card border border-line bg-surface p-4">
          <ActionForm action={allowSignup} submit="Allow" pending="Adding…" variant="secondary">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Email">
                <input name="email" type="email" required autoComplete="off" className={inputClass} placeholder="name@company.com" />
              </Field>
              <Field label="Note (optional)">
                <input name="note" maxLength={300} className={inputClass} placeholder="Who they are" />
              </Field>
            </div>
          </ActionForm>
        </div>
        <DataTable
          dense
          caption="Allowed emails"
          columns={allowedColumns}
          rows={allowed}
          rowKey={(a) => a.email}
          count={allowed.length ? `${num(allowed.length)} allowed` : undefined}
          actions={(a) => (
            <ActionForm action={removeAllowedSignup} submit="Remove" pending="Removing…" size="sm" variant="ghost" inline confirm={`Remove ${a.email}? People who already have an account keep it.`}>
              <input type="hidden" name="email" value={a.email} />
            </ActionForm>
          )}
          empty={<EmptyState icon={<IconUsers />} title="No one added yet" body="Add your own team, or anyone you want to let in without a request." />}
        />
      </Section>
    </>
  );
}
