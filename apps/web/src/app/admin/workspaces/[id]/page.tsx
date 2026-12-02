import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { DataTable, DatePicker, DetailsList, EmptyState, Field, PageSkeleton, Pill, Section, Select, Stat, StatGrid, inputClass, type Column } from "@/components/ui";
import { IconCoins, IconUsers } from "@/components/icons";
import { getWorkspace, type WorkspaceDetail } from "@/lib/admin";
import { adjustCredits, setPlan, setWorkspaceSuspended } from "@/app/admin-actions";
import { ActionForm } from "../../action-form";
import { PLANS } from "../../constants";
import { cap, day, num, when } from "../../format";
import { Avatar, Primary, orNotFound, workspaceId } from "../../shell";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";

export const metadata: Metadata = { title: "Workspace" };

// Team roles (migration 20261201060000): everyone on the team is in every workspace.
const roleTone = { owner: "good", admin: "info", member: "neutral" } as const;
type Member = WorkspaceDetail["members"][number];
type Entry = WorkspaceDetail["ledger"][number];

export default function AdminWorkspace({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={2} rows={4} />}>
      <WorkspaceContent params={params} />
    </Suspense>
  );
}

const memberColumns: Column<Member>[] = [
  {
    key: "who",
    header: "Member",
    cell: (m) => (
      <Primary
        lead={<Avatar name={m.full_name ?? m.email ?? "?"} />}
        sub={
          // The Mac app has no Users page (docs/ux-audit.md, decision 5): the email is plain text there.
          m.email && !CLIMBOS_LOCAL ? (
            <Link href={`/admin/users?q=${encodeURIComponent(m.email)}`} className="hover:text-fg hover:underline">
              {m.email}
            </Link>
          ) : (m.email ?? undefined)
        }
        tags={m.suspended_at ? <Pill tone="bad">Suspended</Pill> : null}
      >
        {m.full_name ?? m.email}
      </Primary>
    ),
  },
  { key: "role", header: "Role", cell: (m) => <Pill tone={roleTone[(m.role in roleTone ? m.role : "member") as keyof typeof roleTone]}>{cap(m.role)}</Pill> },
  { key: "joined", header: "Joined", priority: 2, cell: (m) => day(m.joined_at) },
];

const ledgerColumns: Column<Entry>[] = [
  { key: "delta", header: "Credits", align: "right", width: "w-28", cell: (l) => <span className={l.delta > 0 ? "text-sage" : "text-red"}>{l.delta > 0 ? "+" : ""}{num(l.delta)}</span> },
  { key: "reason", header: "Reason", cell: (l) => <span className="block max-w-[48ch] truncate font-mono text-code text-fg-2">{l.reason}</span> },
  { key: "when", header: "When", priority: 2, cell: (l) => when(l.created_at) },
];

async function WorkspaceContent({ params }: { params: Promise<{ id: string }> }) {
  const id = workspaceId((await params).id);
  const w = await orNotFound(getWorkspace(id));
  const freeUntil = w.plan_free_until ? w.plan_free_until.slice(0, 10) : "";

  return (
    <div className="grid items-start gap-section p-gutter lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-w-0 flex-col gap-section">
        {/* Plans and credits are climbos.app's; the Mac app is the team's own (docs/ux-audit.md, decision 5). */}
        {CLIMBOS_LOCAL ? null : (
          <StatGrid count={2}>
            <Stat icon={<IconCoins />} label="Credit balance" value={num(w.credit_balance)} />
            <Stat icon={<IconUsers />} label="Members" value={num(w.members.length)} />
          </StatGrid>
        )}

        <Section title="Account" card>
          <DetailsList
            items={[
              ...(CLIMBOS_LOCAL
                ? [{ label: "Members", value: num(w.members.length) }]
                : [
                    { label: "Plan", value: cap(w.plan) },
                    { label: "Free until", value: w.plan_free_until ? day(w.plan_free_until) : null },
                    { label: "Plan note", value: w.plan_note },
                  ]),
              { label: "Created", value: day(w.created_at) },
              { label: "Status", value: w.suspended_at ? `Suspended ${day(w.suspended_at)}` : "Active" },
            ]}
          />
        </Section>

        <Section title="Members">
          <DataTable dense caption="Members" columns={memberColumns} rows={w.members} rowKey={(m) => m.user_id} empty={<EmptyState icon={<IconUsers />} title="No members" />} />
        </Section>

        {CLIMBOS_LOCAL ? null : (
          <Section
            title="Recent credit entries"
            actions={
              <Link href={`/admin/audit?workspace=${w.slug}`} className="text-meta text-sage hover:underline">
                Audit log for this workspace
              </Link>
            }
          >
            <DataTable dense caption="Credit entries" columns={ledgerColumns} rows={w.ledger} rowKey={(l) => String(l.id)} empty={<EmptyState icon={<IconCoins />} title="No credit entries yet" />} />
          </Section>
        )}
      </div>

      <div className="flex flex-col gap-3">
        {CLIMBOS_LOCAL ? null : (
          <>
            <Section title="Change plan" description="A free-until date gives a free upgrade." card>
              <ActionForm action={setPlan} submit="Change plan" pending="Changing…" variant="secondary">
                <input type="hidden" name="id" value={w.id} />
                <Field label="Plan">
                  <Select name="plan" defaultValue={w.plan} options={PLANS.map((p) => ({ value: p, label: cap(p) }))} />
                </Field>
                <Field label="Free until (optional)" hint="Free through the end of this day (UTC).">
                  <DatePicker name="free_until" defaultValue={freeUntil} timeZone="UTC" clearable />
                </Field>
                <Field label="Note (optional)">
                  <input name="note" defaultValue={w.plan_note ?? ""} maxLength={300} placeholder="Free upgrade for beta feedback" className={inputClass} />
                </Field>
              </ActionForm>
            </Section>

            <Section title="Grant or remove credits" description="A minus sign removes credits. The balance can't go below zero." card>
              <ActionForm action={adjustCredits} submit="Apply" pending="Applying…" variant="secondary">
                <input type="hidden" name="id" value={w.id} />
                <Field label="Credits">
                  <input name="amount" inputMode="numeric" required placeholder="500 or -200" className={inputClass} />
                </Field>
                <Field label="Note" hint="Shown in the audit log.">
                  <input name="note" maxLength={300} placeholder="Make-good for a failed audit" className={inputClass} />
                </Field>
              </ActionForm>
            </Section>
          </>
        )}

        <Section
          title={w.suspended_at ? "Restore workspace" : "Suspend workspace"}
          description={w.suspended_at ? "Members can edit again once you restore it." : "Members can still look, but nobody can change anything."}
          card
        >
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
              <Field label="Reason (optional)" hint="Shown in the audit log.">
                <input name="reason" maxLength={300} className={inputClass} />
              </Field>
            )}
          </ActionForm>
        </Section>
      </div>
    </div>
  );
}
