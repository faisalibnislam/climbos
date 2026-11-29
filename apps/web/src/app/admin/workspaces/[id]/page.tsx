import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Field, Pill, inputClass } from "@/components/ui";
import { getWorkspace } from "@/lib/admin";
import { adjustCredits, setPlan, setWorkspaceSuspended } from "@/app/admin-actions";
import { ActionForm } from "../../action-form";
import { PLANS } from "../../constants";
import { cap, day, num, when } from "../../format";
import { IconChevronLeft } from "../../icons";
import { Avatar, LoadError, PageHeader, PageSkeleton, Stat } from "../../shell";

export const metadata: Metadata = { title: "Workspace" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const roleTone = { owner: "good", editor: "info", viewer: "neutral" } as const;

export default function AdminWorkspace({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <WorkspaceContent params={params} />
    </Suspense>
  );
}

async function WorkspaceContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return <LoadError message="Workspace not found." />;
  let w;
  try {
    w = await getWorkspace(id);
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const freeUntil = w.plan_free_until ? w.plan_free_until.slice(0, 10) : "";

  return (
    <>
      <PageHeader
        title={w.name}
        subtitle={`/${w.slug} · Created ${day(w.created_at)}`}
        actions={
          <div className="flex items-center gap-2">
            {w.suspended_at ? <Pill tone="bad">Suspended {day(w.suspended_at)}</Pill> : <Pill tone="good">Active</Pill>}
            <Link href="/admin/workspaces" className="inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-[13px] text-fg-2 hover:bg-hover hover:text-fg">
              <IconChevronLeft /> All workspaces
            </Link>
          </div>
        }
      />
      <div className="grid items-start gap-6 p-6 lg:grid-cols-[1fr_340px]">
        <div className="flex min-w-0 flex-col gap-6">
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label="Plan" value={cap(w.plan)} note={w.plan_free_until ? `Free until ${day(w.plan_free_until)}` : (w.plan_note ?? "Paid or default")} />
            <Stat label="Credit balance" value={num(w.credit_balance)} />
            <Stat label="Members" value={num(w.members.length)} />
          </div>

          <Card className="overflow-hidden">
            <p className="border-b border-line px-4 py-3 text-[13px] font-medium">Members</p>
            <ul>
              {w.members.map((m) => {
                const role = (m.role in roleTone ? m.role : "viewer") as keyof typeof roleTone;
                return (
                  <li key={m.user_id} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                    <Avatar name={m.full_name ?? m.email ?? "?"} />
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2 truncate text-[13px] font-medium">
                        {m.full_name ?? m.email}
                        {m.suspended_at ? <Pill tone="bad">Suspended</Pill> : null}
                      </p>
                      <p className="truncate text-xs text-fg-3">
                        <Link href={`/admin/users?q=${encodeURIComponent(m.email ?? "")}`} className="hover:text-fg hover:underline">{m.email}</Link> · Joined {day(m.joined_at)}
                      </p>
                    </div>
                    <Pill tone={roleTone[role]}>{cap(m.role)}</Pill>
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <p className="text-[13px] font-medium">Recent credit entries</p>
              <Link href={`/admin/audit?workspace=${w.slug}`} className="text-xs text-fg-3 hover:text-fg hover:underline">Audit log for this workspace</Link>
            </div>
            {w.ledger.length === 0 ? (
              <p className="px-4 py-6 text-center text-[13px] text-fg-3">No credit entries yet.</p>
            ) : (
              <ul>
                {w.ledger.map((l) => (
                  <li key={l.id} className="flex items-center gap-3 border-b border-line px-4 py-2.5 text-[13px] last:border-0 hover:bg-hover">
                    <span className={`w-20 tabular-nums ${l.delta > 0 ? "text-sage" : "text-red"}`}>{l.delta > 0 ? "+" : ""}{num(l.delta)}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg-2">{l.reason}</span>
                    <span className="text-xs text-fg-3">{when(l.created_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="flex flex-col gap-4">
          <Card className="p-4">
            <p className="mb-1 text-[13px] font-medium">Change plan</p>
            <p className="mb-3 text-xs text-fg-3">Set a free-until date to give a free upgrade. Leave it empty for a normal plan change.</p>
            <ActionForm action={setPlan} submit="Change plan" pending="Changing…">
              <input type="hidden" name="id" value={w.id} />
              <Field label="Plan">
                <select name="plan" defaultValue={w.plan} className={inputClass}>
                  {PLANS.map((p) => <option key={p} value={p}>{cap(p)}</option>)}
                </select>
              </Field>
              <Field label="Free until" hint="Optional. The plan is free through the end of this day (UTC).">
                <input type="date" name="free_until" defaultValue={freeUntil} className={inputClass} />
              </Field>
              <Field label="Note" hint="Optional, for example: free upgrade for beta feedback.">
                <input name="note" defaultValue={w.plan_note ?? ""} maxLength={300} className={inputClass} />
              </Field>
            </ActionForm>
          </Card>

          <Card className="p-4">
            <p className="mb-1 text-[13px] font-medium">Grant or remove credits</p>
            <p className="mb-3 text-xs text-fg-3">Use a minus sign to remove credits. The balance can&apos;t go below zero.</p>
            <ActionForm action={adjustCredits} submit="Apply" pending="Applying…">
              <input type="hidden" name="id" value={w.id} />
              <Field label="Credits">
                <input name="amount" inputMode="numeric" required placeholder="500 or -200" className={inputClass} />
              </Field>
              <Field label="Note" hint="Shown in the audit log.">
                <input name="note" maxLength={300} placeholder="Make-good for a failed audit" className={inputClass} />
              </Field>
            </ActionForm>
          </Card>

          <Card className="p-4">
            <p className="mb-1 text-[13px] font-medium">{w.suspended_at ? "Restore workspace" : "Suspend workspace"}</p>
            <p className="mb-3 text-xs text-fg-3">
              {w.suspended_at
                ? "Members can edit again once you restore it."
                : "Members can still look, but nobody can change anything until you restore it."}
            </p>
            <ActionForm
              action={setWorkspaceSuspended}
              variant={w.suspended_at ? "secondary" : "danger"}
              submit={w.suspended_at ? "Restore workspace" : "Suspend workspace"}
              pending={w.suspended_at ? "Restoring…" : "Suspending…"}
              confirm={w.suspended_at ? undefined : `Suspend ${w.name}? It becomes read-only for all its members.`}
            >
              <input type="hidden" name="id" value={w.id} />
              <input type="hidden" name="suspend" value={w.suspended_at ? "false" : "true"} />
              {w.suspended_at ? null : (
                <Field label="Reason" hint="Optional. Shown in the audit log.">
                  <input name="reason" maxLength={300} className={inputClass} />
                </Field>
              )}
            </ActionForm>
          </Card>
        </div>
      </div>
    </>
  );
}
