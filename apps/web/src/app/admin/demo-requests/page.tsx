import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, EmptyState, Field, Pill, inputClass } from "@/components/ui";
import { IconMail } from "@/components/icons";
import { listAllowedSignups, listDemoRequests, type DemoStatus } from "@/lib/admin";
import { allowSignup, handleDemoRequest, removeAllowedSignup } from "@/app/admin-actions";
import { ActionForm } from "../action-form";
import { PAGE_SIZE } from "../constants";
import { day } from "../format";
import { LoadError, PageHeader, PageSkeleton, Pager, pageNumber, param } from "../shell";

export const metadata: Metadata = { title: "Demo requests" };

type SP = Promise<Record<string, string | string[] | undefined>>;

const FILTERS: { id: DemoStatus | "all"; label: string }[] = [
  { id: "new", label: "New" },
  { id: "approved", label: "Approved" },
  { id: "declined", label: "Declined" },
  { id: "all", label: "All" },
];

const TONE = { new: "info", approved: "good", declined: "neutral" } as const;

export default function DemoRequests({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <DemoContent searchParams={searchParams} />
    </Suspense>
  );
}

async function DemoContent({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const raw = param(sp, "status", 10) || "new";
  const filter = FILTERS.some((f) => f.id === raw) ? (raw as DemoStatus | "all") : "new";
  const page = pageNumber(sp);
  let rows;
  let allowed;
  try {
    [rows, allowed] = await Promise.all([
      listDemoRequests(filter === "all" ? null : filter, PAGE_SIZE, (page - 1) * PAGE_SIZE),
      listAllowedSignups(),
    ]);
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const total = Number(rows[0]?.total ?? 0);

  return (
    <>
      <PageHeader
        title="Demo requests"
        subtitle="Approving a request from climbos.app/demo lets that email sign in with Google."
      />
      <div className="flex flex-col gap-6 p-6">
        <p className="-mb-3 text-xs text-fg-3">climbOS is invite-only. Email people yourself to set up a time.</p>
        <nav className="flex flex-wrap gap-1" aria-label="Filter requests">
          {FILTERS.map((f) => (
            <Link
              key={f.id}
              href={f.id === "new" ? "/admin/demo-requests" : `/admin/demo-requests?status=${f.id}`}
              className={`flex h-7 items-center rounded-md px-2.5 text-[13px] ${
                f.id === filter ? "bg-surface font-medium text-fg shadow-xs ring-1 ring-line" : "text-fg-2 hover:bg-hover hover:text-fg"
              }`}
            >
              {f.label}
            </Link>
          ))}
        </nav>

        <Card className="overflow-hidden">
          {rows.length === 0 ? (
            <EmptyState
              icon={<IconMail />}
              title={filter === "new" ? "No new requests" : "Nothing here"}
              body={filter === "new" ? "New requests from climbos.app/demo show up here." : "Try another filter."}
            />
          ) : (
            <ul>
              {rows.map((r) => (
                <li key={r.id} className="flex flex-wrap items-start gap-3 border-b border-line px-4 py-3 last:border-0">
                  <div className="min-w-0 flex-1 basis-72">
                    <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium">
                      {r.name}
                      {r.company ? <span className="font-normal text-fg-2">· {r.company}</span> : null}
                      <Pill tone={TONE[r.status]}>{r.status === "new" ? "New" : r.status === "approved" ? "Approved" : "Declined"}</Pill>
                      {r.has_account ? <Pill tone="good">Has an account</Pill> : null}
                    </p>
                    <p className="truncate text-xs text-fg-3">
                      <a href={`mailto:${r.email}`} className="underline-offset-2 hover:text-fg hover:underline">{r.email}</a>
                      {r.website ? (
                        <>
                          {" · "}
                          <a href={/^https?:\/\//i.test(r.website) ? r.website : `https://${r.website}`} target="_blank" rel="noopener noreferrer nofollow" className="underline-offset-2 hover:text-fg hover:underline">
                            {r.website.replace(/^https?:\/\//i, "").replace(/\/$/, "")}
                          </a>
                        </>
                      ) : null}
                      {" · "}Asked {day(r.updated_at)}
                      {r.handled_at ? ` · ${r.status === "approved" ? "Approved" : "Declined"} ${day(r.handled_at)}${r.handled_by_email ? ` by ${r.handled_by_email}` : ""}` : ""}
                    </p>
                    {r.message ? <p className="mt-1.5 whitespace-pre-line text-[13px] text-fg-2">{r.message}</p> : null}
                  </div>
                  {r.status === "new" ? (
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <ActionForm action={handleDemoRequest} submit="Approve" pending="Approving…" size="sm" inline>
                        <input type="hidden" name="id" value={r.id} />
                        <input type="hidden" name="approve" value="true" />
                      </ActionForm>
                      <ActionForm action={handleDemoRequest} submit="Decline" pending="Declining…" size="sm" variant="secondary" inline confirm={`Decline ${r.email}?`}>
                        <input type="hidden" name="id" value={r.id} />
                        <input type="hidden" name="approve" value="false" />
                      </ActionForm>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Pager base="/admin/demo-requests" params={filter === "new" ? {} : { status: filter }} page={page} pageSize={PAGE_SIZE} total={total} />

        <section className="flex flex-col gap-3">
          <div>
            <h2 className="text-[15px]">Allowed emails</h2>
            <p className="text-[13px] text-fg-2">
              These people can sign in with Google even though sign-ups are closed. Use it for your own team or anyone you
              want to let in without a request. People you invite to a workspace don&apos;t need to be here.
            </p>
          </div>
          <Card className="p-4">
            <ActionForm action={allowSignup} submit="Allow" pending="Adding…" className="sm:flex-row sm:items-end">
              <div className="grid flex-1 gap-3 sm:grid-cols-2">
                <Field label="Email">
                  <input name="email" type="email" required autoComplete="off" className={inputClass} placeholder="name@company.com" />
                </Field>
                <Field label="Note (optional)">
                  <input name="note" maxLength={300} className={inputClass} placeholder="Who they are" />
                </Field>
              </div>
            </ActionForm>
          </Card>
          {allowed.length ? (
            <Card className="overflow-hidden">
              <ul>
                {allowed.map((a) => (
                  <li key={a.email} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 last:border-0">
                    <div className="min-w-0 flex-1 basis-60">
                      <p className="flex items-center gap-2 truncate text-[13px] font-medium">
                        {a.email}
                        {a.has_account ? <Pill tone="good">Signed in</Pill> : <Pill>Not signed in yet</Pill>}
                      </p>
                      <p className="truncate text-xs text-fg-3">
                        {a.note ? `${a.note} · ` : ""}Added {day(a.created_at)}
                        {a.added_by_email ? ` by ${a.added_by_email}` : ""}
                      </p>
                    </div>
                    <ActionForm action={removeAllowedSignup} submit="Remove" pending="Removing…" size="sm" variant="ghost" inline confirm={`Remove ${a.email}? People who already have an account keep it.`}>
                      <input type="hidden" name="email" value={a.email} />
                    </ActionForm>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </section>
      </div>
    </>
  );
}
