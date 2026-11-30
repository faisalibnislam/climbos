import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { poolMailboxCap, WARMUP_STAGE_CAPS } from "@climbos/leads/outreach";
import { Card, Checkbox, Disclosure, EmptyState, Field, NumberInput, PageHeader, PageSkeleton, Pill, Select, Stat, StatGrid, inputClass } from "@/components/ui";
import { IconMail } from "@/components/icons";
import { mailboxOptions } from "@/lib/outreach-mailbox";
import { createClient } from "@/lib/supabase/server";
import { ActionForm } from "../action-form";
import { num, when } from "../format";
import { isOwner } from "../gate";
import { addPlatformSuppression, checkOutreachNow, removePlatformSuppression, saveOutreachService, savePoolMailbox } from "./actions";

export const metadata: Metadata = { title: "Managed sending" };

type Mailbox = {
  id: string;
  address: string;
  display_name: string | null;
  has_password: boolean;
  connected: boolean;
  smtp_host: string | null;
  smtp_port: number | null;
  imap_host: string | null;
  imap_port: number | null;
  daily_cap: number;
  warmup_stage: number;
  stage_changed_at: string;
  status: "active" | "paused" | "retired";
  status_reason: string | null;
  health: { measured_limit?: number; sent_today?: number; headroom?: number; paused_by_provider?: boolean; connected?: boolean; error?: string; checked_at?: string };
  last_synced_at: string | null;
  last_error: string | null;
  sent_today: number;
  sent_7d: number;
  bounced_7d: number;
  replied_7d: number;
  opted_out_7d: number;
};

type Overview = {
  service: {
    enabled: boolean;
    configured: boolean;
    bridge_label: string | null;
    health: { ok?: boolean; ready?: boolean; message?: string | null; patches?: Record<string, boolean>; versions?: Record<string, string>; checked_at?: string };
    last_checked_at: string | null;
    last_error: string | null;
    available: boolean;
  };
  limits: { default: number; max: number };
  mailboxes: Mailbox[];
  usage: { workspaces_managed: number; workspaces_own: number; own_needing_reconnect: number; managed_waiting: number; managed_sent_today: number; platform_suppressions: number };
  suppressions: { value: string; reason: string | null; source: string; created_at: string }[];
};

export default function AdminOutreach() {
  return (
    <>
      <PageHeader title="Managed sending" description="The shared sending service, its mailbox pool and the suppression list. It stays off until the legal review." />
      <Suspense fallback={<PageSkeleton tiles={4} rows={4} />}>
        <OutreachContent />
      </Suspense>
    </>
  );
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");
const STATUS_TONE = { active: "good", paused: "warn", retired: "neutral" } as const;

async function OutreachContent() {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_outreach_overview");
  // A failure throws to admin/error.tsx.
  if (error || !data) throw new Error(error?.message ?? "Couldn't load managed sending.");
  const o = data as Overview;
  const owner = await isOwner();
  const options = mailboxOptions();
  const h = o.service.health ?? {};
  const capacity = o.mailboxes.reduce((n, m) => n + poolMailboxCap(m), 0);
  const brokenPatch = Object.entries(h.patches ?? {}).filter(([, on]) => !on).map(([k]) => k.replace("_", " "));

  const serviceTone = !o.service.configured ? "neutral" : !o.service.enabled ? "warn" : o.service.last_error ? "bad" : h.ready ? "good" : "warn";
  const serviceLabel = !o.service.configured ? "Not set up" : !o.service.enabled ? "Off" : o.service.last_error ? "Problem" : h.ready ? "Sending" : "Not ready";

  return (
    <>
      <div className="flex flex-col gap-section p-gutter">
        <StatGrid count={4}>
          <Stat label="Pool capacity today" value={num(capacity)} delta={{ label: `${o.mailboxes.filter((m) => m.status === "active").length} active mailboxes`, tone: "neutral" }} />
          <Stat label="Sent today (managed)" value={num(o.usage.managed_sent_today)} delta={{ label: `${num(o.usage.managed_waiting)} waiting`, tone: "neutral" }} />
          <Stat
            label="Workspaces on managed sending"
            value={num(o.usage.workspaces_managed)}
            delta={{ label: `${num(o.usage.workspaces_own)} on their own mailbox`, tone: o.usage.own_needing_reconnect ? "bad" : "neutral" }}
          />
          <Stat label="Platform suppressions" value={num(o.usage.platform_suppressions)} />
        </StatGrid>
        {o.usage.own_needing_reconnect ? <p className="text-meta text-red">{num(o.usage.own_needing_reconnect)} own mailboxes need reconnecting.</p> : null}

        <div className="grid items-start gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
          <Card className="flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-section-title">
                Managed service <Pill tone={serviceTone}>{serviceLabel}</Pill>
              </h2>
              <ActionForm action={checkOutreachNow} inline size="sm" variant="secondary" submit="Check now" pending="Asking…" />
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-meta">
              <dt className="text-fg-2">Bridge</dt>
              <dd className="font-mono">{o.service.bridge_label ?? "none saved"}</dd>
              <dt className="text-fg-2">Checked</dt>
              <dd>{when(o.service.last_checked_at)}</dd>
              <dt className="text-fg-2">Takes new batches</dt>
              <dd>{o.service.available ? "Yes" : "No (needs a bridge, switched on, and an active mailbox)"}</dd>
              {h.versions ? (
                <>
                  <dt className="text-fg-2">Versions</dt>
                  <dd className="font-mono">
                    openoutsend {h.versions.openoutsend || "?"}, bridge {h.versions.bridge || "?"}
                  </dd>
                </>
              ) : null}
            </dl>
            {o.service.last_error ? <p className="text-meta text-red">{o.service.last_error}</p> : null}
            {h.message && !o.service.last_error ? <p className="text-meta text-fg-2">{h.message}</p> : null}
            {brokenPatch.length ? <p className="text-meta text-red">The bridge isn&apos;t applying: {brokenPatch.join(", ")}. Check the OpenOutSend version before sending.</p> : null}
            {owner ? (
              <Disclosure
                className="text-ui"
                defaultOpen={!o.service.configured}
                summary={o.service.configured ? "Change the bridge or switch sending" : "Connect the bridge"}
                summaryClassName="text-meta text-fg-2"
              >
                <ActionForm action={saveOutreachService} submit="Save" pending="Saving…" className="mt-3">
                  <Field label="Bridge URL" hint="The bridge's private Fly address, for example http://climbos-outreach.internal:8080. Leave empty to keep the saved one.">
                    <input name="url" placeholder="http://climbos-outreach.internal:8080" autoComplete="off" className={inputClass} />
                  </Field>
                  <Field label="Bridge token" hint="The BRIDGE_TOKEN set on the Fly app. Encrypted before it's stored; it never shows again.">
                    <input name="token" type="password" autoComplete="off" className={`${inputClass} font-mono`} />
                  </Field>
                  <label className="flex items-center gap-2 text-ui">
                    <Checkbox name="enabled" defaultChecked={o.service.enabled} /> Send through it (workspaces without their own mailbox)
                  </label>
                  {o.service.configured ? (
                    <label className="flex items-center gap-2 text-meta text-red">
                      <Checkbox name="clear" /> Remove the saved bridge (switches managed sending off)
                    </label>
                  ) : null}
                </ActionForm>
              </Disclosure>
            ) : null}
          </Card>

          <Card className="flex flex-col gap-3 p-4">
            <h2 className="text-section-title">Daily limits</h2>
            <p className="text-meta text-fg-2">New people a day per workspace. Owners pick their own number up to the maximum; this applies to managed sending and own mailboxes alike.</p>
            <p className="text-ui">
              Starting limit {o.limits.default}, maximum {o.limits.max} new people a day
            </p>
            <Link href="/admin/settings#sending-limits" className="w-fit text-meta text-sage hover:underline">
              Change them in Settings
            </Link>
            <p className="text-meta text-fg-2">
              Own mailbox options shown to customers: Gmail {options.gmail ? "on" : "off (GOOGLE_CLIENT_ID/SECRET)"}, Outlook {options.outlook ? "on" : "off (MICROSOFT_CLIENT_ID/SECRET)"}.
            </p>
          </Card>
        </div>

        <Card className="overflow-hidden">
          <div className="border-b border-line px-4 py-3">
            <h2 className="text-section-title">Mailbox pool</h2>
            <p className="text-meta text-fg-2">
              Each mailbox starts at warm-up stage 1 ({WARMUP_STAGE_CAPS.join(", ")} new people a day for stages 1 to 5) and moves up after a clean week. One with 8% bounces or 5% opt-outs in a week is paused. The bridge also keeps OpenOutSend&apos;s own measured ramp, so the smaller number wins.
            </p>
          </div>
          {o.mailboxes.length === 0 ? (
            <EmptyState icon={<IconMail />} title="No mailboxes yet" body={owner ? "Add the first sending mailbox below." : "A platform owner adds sending mailboxes."} />
          ) : (
            <ul>
              {o.mailboxes.map((m) => (
                <li key={m.id} className="flex flex-col gap-2 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <p className="flex min-w-0 flex-1 basis-60 items-center gap-2 text-ui font-medium">
                      <span className="truncate font-mono">{m.address}</span>
                      <Pill tone={STATUS_TONE[m.status]}>{m.status}</Pill>
                      {m.status !== "retired" ? m.connected ? <Pill tone="good">Connected</Pill> : <Pill tone="warn">Not connected yet</Pill> : null}
                    </p>
                    <p className="tnum text-meta text-fg-2">
                      Stage {m.warmup_stage}, cap {poolMailboxCap(m)}/day{m.health.measured_limit !== undefined ? `, measured ${m.health.measured_limit}` : ""}, today {m.health.sent_today ?? m.sent_today}
                    </p>
                    <p className="tnum text-meta text-fg-2">
                      7 days: {m.sent_7d} sent, {pct(m.bounced_7d, m.sent_7d)} bounced, {pct(m.opted_out_7d, m.sent_7d)} opted out, {m.replied_7d} replies
                    </p>
                  </div>
                  {m.status_reason ? <p className="text-meta text-fg-2">{m.status_reason}</p> : null}
                  {m.last_error ? <p className="text-meta text-red">{m.last_error}</p> : null}
                  {m.health.paused_by_provider ? <p className="text-meta text-red">The provider is refusing mail from this box today.</p> : null}
                  {owner ? (
                    <Disclosure summary="Edit" summaryClassName="w-fit! rounded-control px-1.5 py-0.5 text-meta text-fg-2 hover:bg-hover hover:text-fg">
                      <MailboxForm m={m} />
                    </Disclosure>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="grid items-start gap-section lg:grid-cols-2">
          {owner ? (
            <Card className="p-4">
              <h2 className="mb-1 text-section-title">Add a sending mailbox</h2>
              <p className="mb-3 text-meta text-fg-2">
                Use a mailbox on a dedicated sending domain (not climbos.app itself), with SPF, DKIM and DMARC set up, and an app password. The bridge checks it with an SMTP login.
              </p>
              <MailboxForm />
            </Card>
          ) : null}

          <Card className="flex flex-col gap-3 p-4">
            <h2 className="text-section-title">Platform suppression list</h2>
            <p className="text-meta text-fg-2">
              No climbOS outreach emails these addresses or domains, from any workspace or mailbox. Opt-outs and bounces from managed sending land here automatically.
            </p>
            <ActionForm action={addPlatformSuppression} inline size="sm" variant="secondary" submit="Add" pending="Adding…" className="justify-start">
              <input name="value" required placeholder="person@example.com or example.com" aria-label="Email or domain" className={`${inputClass} h-7 min-w-56 flex-[2_1_14rem] text-meta`} />
              <input name="reason" placeholder="Reason (optional)" aria-label="Reason" className={`${inputClass} h-7 min-w-36 flex-[1_1_9rem] text-meta`} />
            </ActionForm>
            {o.suppressions.length ? (
              <ul className="flex flex-col text-meta">
                {o.suppressions.map((s) => (
                  <li key={s.value} className="flex items-center justify-between gap-2 border-b border-line py-1.5 last:border-0">
                    <span className="min-w-0 truncate">
                      <span className="font-mono">{s.value}</span> <span className="text-fg-2">{s.source.replace("_", " ")}{s.reason ? `, ${s.reason}` : ""}</span>
                    </span>
                    {owner ? (
                      <ActionForm action={removePlatformSuppression} inline size="sm" variant="ghost" submit="Remove" pending="…" confirm={`Let climbOS outreach email ${s.value} again?`}>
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
    </>
  );
}

function MailboxForm({ m }: { m?: Mailbox }) {
  return (
    <ActionForm action={savePoolMailbox} submit={m ? "Save mailbox" : "Add mailbox"} pending="Saving…" className="mt-2">
      {m ? <input type="hidden" name="id" value={m.id} /> : null}
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(13rem,1fr))]">
        {m ? null : (
          <Field label="Address">
            <input name="address" type="email" required placeholder="hello@send.example.com" className={inputClass} />
          </Field>
        )}
        <Field label="Display name" hint="Only used if a message has no workspace name.">
          <input name="display_name" maxLength={120} defaultValue={m?.display_name ?? ""} placeholder="climbOS" className={inputClass} />
        </Field>
        <Field label={m ? "New app password" : "App password"} hint={m ? "Leave empty to keep the saved one." : "Encrypted before it's stored."}>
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
              { value: "paused", label: "Paused (finishes open threads, starts none)" },
              { value: "retired", label: "Retired" },
            ]}
          />
        </Field>
      </div>
      <Disclosure className="text-meta" summary="Not Google Workspace? Server settings" summaryClassName="text-fg-2">
        <div className="mt-2 grid gap-3 sm:grid-cols-4">
          <Field label="SMTP host">
            <input name="smtp_host" defaultValue={m?.smtp_host ?? ""} placeholder="smtp.gmail.com" className={inputClass} />
          </Field>
          <Field label="SMTP port">
            <NumberInput name="smtp_port" min={1} max={65535} defaultValue={m?.smtp_port ?? ""} placeholder="587" />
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
