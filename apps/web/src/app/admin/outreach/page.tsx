import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { WARMUP_STAGE_CAPS } from "@climbos/leads/outreach";
import { Card, Disclosure, EmptyState, Field, NumberInput, PageHeader, PageSkeleton, Pill, Select, Stat, StatGrid, inputClass } from "@/components/ui";
import { IconMail } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { ActionForm } from "../action-form";
import { num, when } from "../format";
import { isOwner } from "../gate";
import { addPlatformSuppression, checkOutreachNow, removePlatformSuppression, savePoolMailbox } from "./actions";
import { domainDns, managedChecklist, managedReady, type CheckState, type ManagedSending, type PoolMailbox } from "./checklist";

export const metadata: Metadata = { title: "Managed sending" };

// Admin › Managed sending: climbOS's own sending mailboxes, which workspaces
// add beside their own Gmail or Outlook (Outreach › Mailboxes). The checklist
// says what's still missing; the pool, who uses each mailbox, and the
// platform-wide suppression list. Sending itself is the outreach engine's.

type Suppression = { value: string; reason: string | null; source: string; created_at: string };

export default function AdminOutreach() {
  return (
    <>
      <PageHeader title="Managed sending" description="climbOS's own sending mailboxes, offered to workspaces beside their own Gmail or Outlook." />
      <Suspense fallback={<PageSkeleton tiles={4} rows={4} label="Loading managed sending" />}>
        <OutreachContent />
      </Suspense>
    </>
  );
}

const STATUS_TONE = { active: "good", paused: "warn", retired: "neutral" } as const;
const STATE: Record<CheckState, { tone: "good" | "bad" | "warn" | "neutral"; label: string }> = {
  done: { tone: "good", label: "Done" },
  missing: { tone: "bad", label: "Missing" },
  attention: { tone: "warn", label: "Check" },
  optional: { tone: "neutral", label: "Optional" },
};

async function OutreachContent() {
  const supabase = await createClient();
  const [managed, overview] = await Promise.all([supabase.rpc("admin_managed_sending"), supabase.rpc("admin_outreach_overview")]);
  // A failure throws to admin/error.tsx.
  if (managed.error || !managed.data) throw new Error(managed.error?.message ?? "Couldn't load managed sending.");
  const o = managed.data as ManagedSending;
  const suppressions = ((overview.data as { suppressions?: Suppression[] } | null)?.suppressions ?? []) as Suppression[];
  const owner = await isOwner();
  const items = managedChecklist(o);
  const ready = managedReady(items);
  const capacity = o.mailboxes.reduce((n, m) => n + m.cap, 0);
  const sentToday = o.mailboxes.reduce((n, m) => n + Number(m.sent_today), 0);
  const inUse = o.mailboxes.filter((m) => m.workspace).length;
  const dns = new Map(domainDns(o.mailboxes).map((d) => [d.domain, d]));

  return (
    <div className="flex flex-col gap-section p-gutter">
      <StatGrid count={4}>
        <Stat label="Pool capacity today" value={num(capacity)} delta={{ label: `${o.mailboxes.filter((m) => m.status === "active").length} active mailboxes`, tone: "neutral" }} />
        <Stat label="Sent today (managed)" value={num(sentToday)} />
        <Stat label="Mailboxes in use" value={num(inUse)} delta={{ label: `${num(o.mailboxes.length - inUse)} free or paused`, tone: "neutral" }} />
        <Stat label="Platform suppressions" value={num(o.suppressions)} />
      </StatGrid>

      <Card className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-section-title">
            What managed sending needs <Pill tone={ready ? "good" : "warn"}>{ready ? "Ready" : "Not ready yet"}</Pill>
          </h2>
          <ActionForm action={checkOutreachNow} inline size="sm" variant="secondary" submit="Check now" pending="Asking…" />
        </div>
        <p className="text-meta text-fg-2">
          Every campaign still needs a person&apos;s approval; nothing here sends by itself. Last checked {when(o.engine_checked_at)}. Each domain sends at most {num(o.domain_daily_max)} cold emails a day, each mailbox at most {num(o.mailbox_daily_max)}.
        </p>
        <ul className="flex flex-col">
          {items.map((i) => (
            <li key={i.key} className="flex flex-wrap items-start gap-x-3 gap-y-1 border-b border-line py-2 last:border-0">
              <span className="w-20 shrink-0">
                <Pill tone={STATE[i.state].tone}>{STATE[i.state].label}</Pill>
              </span>
              <span className="min-w-0 flex-1 basis-64">
                <span className="block text-ui font-medium">
                  {i.label}
                  {i.owner ? <span className="ml-2 text-meta font-normal text-fg-2">Owner, outside climbOS</span> : null}
                </span>
                <span className="block text-meta text-fg-2">{i.detail}</span>
              </span>
              {i.href && i.state !== "done" ? (
                <Link href={i.href} className="shrink-0 text-meta text-sage hover:underline">
                  Open
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>

      <Card className="overflow-hidden">
        <div className="border-b border-line px-4 py-3">
          <h2 className="text-section-title">Mailbox pool</h2>
          <p className="text-meta text-fg-2">
            Stages 1 to 5 send {WARMUP_STAGE_CAPS.join(", ")} new people a day; a mailbox moves up after a clean week and pauses at 8% bounces, 5% opt-outs or 3 spam complaints.
          </p>
        </div>
        {o.mailboxes.length === 0 ? (
          <EmptyState icon={<IconMail />} title="No sending mailboxes yet" body={owner ? "Add the first one below." : "An Owner or Admin adds sending mailboxes."} />
        ) : (
          <ul>
            {o.mailboxes.map((m) => (
              <PoolRow key={m.id} m={m} owner={owner} dnsFailing={dns.get(m.domain)?.failing ?? []} />
            ))}
          </ul>
        )}
      </Card>

      <div className="grid items-start gap-section lg:grid-cols-2">
        {owner ? (
          <Card className="p-4">
            <h2 className="mb-1 text-section-title">Add a sending mailbox</h2>
            <p className="mb-3 text-meta text-fg-2">A mailbox on a sending domain (never climbos.app or your main domain), with SPF, DKIM and DMARC, and an app password.</p>
            <MailboxForm />
          </Card>
        ) : null}

        <Card className="flex flex-col gap-3 p-4">
          <h2 className="text-section-title">Platform suppression list</h2>
          <p className="text-meta text-fg-2">No climbOS mailbox emails these addresses or domains, for any workspace. Opt-outs, bounces and spam complaints on climbOS mailboxes land here.</p>
          <ActionForm action={addPlatformSuppression} inline size="sm" variant="secondary" submit="Add" pending="Adding…" className="justify-start">
            <input name="value" required placeholder="person@example.com or example.com" aria-label="Email or domain" className={`${inputClass} h-7 min-w-56 flex-[2_1_14rem] text-meta`} />
            <input name="reason" placeholder="Reason (optional)" aria-label="Reason" className={`${inputClass} h-7 min-w-36 flex-[1_1_9rem] text-meta`} />
          </ActionForm>
          {suppressions.length ? (
            <ul className="flex flex-col text-meta">
              {suppressions.map((s) => (
                <li key={s.value} className="flex items-center justify-between gap-2 border-b border-line py-1.5 last:border-0">
                  <span className="min-w-0 truncate">
                    <span className="font-mono">{s.value}</span> <span className="text-fg-2">{s.source.replace("_", " ")}{s.reason ? `, ${s.reason}` : ""}</span>
                  </span>
                  {owner ? (
                    <ActionForm action={removePlatformSuppression} inline size="sm" variant="ghost" submit="Remove" pending="…" confirm={`Let climbOS mailboxes email ${s.value} again?`}>
                      <input type="hidden" name="value" value={s.value} />
                    </ActionForm>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-meta text-fg-2">Nothing on it yet.</p>
          )}
        </Card>
      </div>
    </div>
  );
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "–");

function PoolRow({ m, owner, dnsFailing }: { m: PoolMailbox; owner: boolean; dnsFailing: string[] }) {
  const signIn = m.health.connected === true ? { tone: "good" as const, label: "Signs in" } : m.health.connected === false ? { tone: "bad" as const, label: "Refused" } : null;
  return (
    <li className="flex flex-col gap-2 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <p className="flex min-w-0 flex-1 basis-60 items-center gap-2 text-ui font-medium">
          <span className="truncate font-mono">{m.address}</span>
          <Pill tone={STATUS_TONE[m.status]}>{m.status}</Pill>
          {m.status !== "retired" && signIn ? <Pill tone={signIn.tone}>{signIn.label}</Pill> : null}
        </p>
        <p className="tnum text-meta text-fg-2">
          {m.provider === "outlook" ? "Microsoft 365" : "Google Workspace"}, stage {m.warmup_stage}, {m.cap}/day, today {m.sent_today}
        </p>
        <p className="tnum text-meta text-fg-2">
          7 days: {m.sent_7d} sent, {pct(m.bounced_7d, m.sent_7d)} bounced, {m.complaints_7d} complaints
        </p>
      </div>
      <p className="text-meta text-fg-2">
        {m.workspace ? (
          <>
            Used by <Link href={`/admin/workspaces/${m.workspace.id}`} className="text-sage hover:underline">{m.workspace.name}</Link>
            {m.workspace.has_postal_address ? "" : " (no postal address yet: sending waits for it)"}
          </>
        ) : m.status === "active" && m.has_password ? (
          "Free: any workspace owner can add it."
        ) : (
          "Not in use."
        )}
        {dnsFailing.length ? <span className="text-red"> DNS: {dnsFailing.join(", ")} not passing on {m.domain}.</span> : null}
      </p>
      {m.status_reason ? <p className="text-meta text-fg-2">{m.status_reason}</p> : null}
      {m.last_error ? <p className="text-meta text-red">{m.last_error}</p> : null}
      {owner ? (
        <Disclosure summary="Edit" summaryClassName="w-fit! rounded-control px-1.5 py-0.5 text-meta text-fg-2 hover:bg-hover hover:text-fg">
          <MailboxForm m={m} />
        </Disclosure>
      ) : null}
    </li>
  );
}

function MailboxForm({ m }: { m?: PoolMailbox }) {
  return (
    <ActionForm action={savePoolMailbox} submit={m ? "Save mailbox" : "Add mailbox"} pending="Saving…" className="mt-2">
      {m ? <input type="hidden" name="id" value={m.id} /> : null}
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(13rem,1fr))]">
        {m ? null : (
          <Field label="Address">
            <input name="address" type="email" required placeholder="ann@send.example.com" className={inputClass} />
          </Field>
        )}
        <Field label="Display name" hint="Only used when a workspace has no sender name.">
          <input name="display_name" maxLength={120} defaultValue={m?.display_name ?? ""} placeholder="climbOS" className={inputClass} />
        </Field>
        <Field label={m ? "New app password" : "App password"} hint={m ? "Leave empty to keep the saved one." : "Sealed with the team key; never shown again."}>
          <input name="password" type="password" autoComplete="new-password" required={!m} className={`${inputClass} font-mono`} />
        </Field>
        <Field label="Daily cap" hint="1 to 200; the stage may lower it.">
          <NumberInput name="daily_cap" min={1} max={200} defaultValue={m?.daily_cap ?? 30} />
        </Field>
        <Field label="Warm-up stage">
          <Select
            name="warmup_stage"
            defaultValue={String(m?.warmup_stage ?? 1)}
            options={WARMUP_STAGE_CAPS.map((c, i) => ({ value: String(i + 1), label: `Stage ${i + 1} (${c} a day)` }))}
          />
        </Field>
        <Field label="Status">
          <Select
            name="status"
            defaultValue={m?.status ?? "active"}
            options={[
              { value: "active", label: "Active" },
              { value: "paused", label: "Paused (workspaces' copies pause too)" },
              { value: "retired", label: "Retired" },
            ]}
          />
        </Field>
      </div>
      <Disclosure className="text-meta" summary="Microsoft 365 or another host? Server settings" summaryClassName="text-fg-2">
        <p className="mt-2 text-meta text-fg-2">Google Workspace needs nothing here. Microsoft 365: SMTP smtp.office365.com port 587, IMAP outlook.office365.com port 993.</p>
        <div className="mt-2 grid gap-3 sm:grid-cols-4">
          <Field label="SMTP host">
            <input name="smtp_host" defaultValue={m?.smtp_host ?? ""} placeholder="smtp.gmail.com" className={inputClass} />
          </Field>
          <Field label="SMTP port">
            <NumberInput name="smtp_port" min={1} max={65535} defaultValue={m?.smtp_port ?? ""} placeholder="465" />
          </Field>
          <Field label="IMAP host">
            <input name="imap_host" defaultValue={m?.imap_host ?? ""} placeholder="imap.gmail.com" className={inputClass} />
          </Field>
          <Field label="IMAP port">
            <NumberInput name="imap_port" min={1} max={65535} defaultValue={m?.imap_port ?? ""} placeholder="993" />
          </Field>
        </div>
      </Disclosure>
    </ActionForm>
  );
}
