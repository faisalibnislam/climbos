import type { Metadata } from "next";
import { Suspense } from "react";
import { poolMailboxCap, WARMUP_STAGE_CAPS } from "@climbos/leads/outreach";
import { Card, EmptyState, Field, Pill, inputClass } from "@/components/ui";
import { IconMail } from "@/components/icons";
import { mailboxOptions } from "@/lib/outreach-mailbox";
import { createClient } from "@/lib/supabase/server";
import { ActionForm } from "../action-form";
import { num, when } from "../format";
import { isOwner } from "../gate";
import { LoadError, PageHeader, PageSkeleton, Stat } from "../shell";
import { addPlatformSuppression, checkOutreachNow, removePlatformSuppression, saveOutreachLimits, saveOutreachService, savePoolMailbox } from "./actions";

export const metadata: Metadata = { title: "Outreach" };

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
    <Suspense fallback={<PageSkeleton />}>
      <OutreachContent />
    </Suspense>
  );
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");
const STATUS_TONE = { active: "good", paused: "warn", retired: "neutral" } as const;

async function OutreachContent() {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_outreach_overview");
  if (error || !data) return <LoadError message={error?.message ?? "Couldn't load outreach."} />;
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
      <PageHeader
        title="Outreach"
        subtitle="climbOS managed sending: the shared OpenOutreach bridge, its mailbox pool, and the limits every workspace sends within. Customers only see “climbOS managed sending” or their own Gmail or Outlook."
      />
      <div className="flex flex-col gap-6 p-6">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Pool capacity today" value={num(capacity)} note={`${o.mailboxes.filter((m) => m.status === "active").length} active mailboxes`} />
          <Stat label="Sent today (managed)" value={num(o.usage.managed_sent_today)} note={`${num(o.usage.managed_waiting)} waiting for a first email`} />
          <Stat label="Workspaces" value={num(o.usage.workspaces_managed)} note={`managed · ${num(o.usage.workspaces_own)} on their own mailbox${o.usage.own_needing_reconnect ? ` (${o.usage.own_needing_reconnect} need reconnecting)` : ""}`} />
          <Stat label="Platform suppressions" value={num(o.usage.platform_suppressions)} />
        </div>

        <div className="grid items-start gap-6 lg:grid-cols-[1fr_360px]">
          <Card className="flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-2 text-[13px] font-medium">
                Managed service <Pill tone={serviceTone}>{serviceLabel}</Pill>
              </p>
              <ActionForm action={checkOutreachNow} inline size="sm" variant="secondary" submit="Check now" pending="Asking…" />
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
              <dt className="text-fg-3">Bridge</dt>
              <dd className="font-mono">{o.service.bridge_label ?? "none saved"}</dd>
              <dt className="text-fg-3">Checked</dt>
              <dd>{when(o.service.last_checked_at)}</dd>
              <dt className="text-fg-3">Takes new batches</dt>
              <dd>{o.service.available ? "Yes" : "No (needs a bridge, switched on, and an active mailbox)"}</dd>
              {h.versions ? (
                <>
                  <dt className="text-fg-3">Versions</dt>
                  <dd className="font-mono">
                    openoutsend {h.versions.openoutsend || "?"} · bridge {h.versions.bridge || "?"}
                  </dd>
                </>
              ) : null}
            </dl>
            {o.service.last_error ? <p className="text-xs text-red">{o.service.last_error}</p> : null}
            {h.message && !o.service.last_error ? <p className="text-xs text-fg-2">{h.message}</p> : null}
            {brokenPatch.length ? <p className="text-xs text-red">The bridge isn&apos;t applying: {brokenPatch.join(", ")}. Check the OpenOutSend version before sending.</p> : null}
            {owner ? (
              <details className="text-[13px]" open={!o.service.configured}>
                <summary className="cursor-pointer text-xs text-fg-2">{o.service.configured ? "Change the bridge or switch sending" : "Connect the bridge"}</summary>
                <ActionForm action={saveOutreachService} submit="Save" pending="Saving…" className="mt-3">
                  <Field label="Bridge URL" hint="The bridge's private Fly address, for example http://climbos-outreach.internal:8080. Leave empty to keep the saved one.">
                    <input name="url" placeholder="http://climbos-outreach.internal:8080" autoComplete="off" className={inputClass} />
                  </Field>
                  <Field label="Bridge token" hint="The BRIDGE_TOKEN set on the Fly app. Encrypted before it's stored; it never shows again.">
                    <input name="token" type="password" autoComplete="off" className={`${inputClass} font-mono`} />
                  </Field>
                  <label className="flex items-center gap-2 text-[13px]">
                    <input type="checkbox" name="enabled" defaultChecked={o.service.enabled} /> Send through it (workspaces without their own mailbox)
                  </label>
                  {o.service.configured ? (
                    <label className="flex items-center gap-2 text-xs text-red">
                      <input type="checkbox" name="clear" /> Remove the saved bridge (switches managed sending off)
                    </label>
                  ) : null}
                </ActionForm>
              </details>
            ) : null}
          </Card>

          <Card className="flex flex-col gap-3 p-4">
            <p className="text-[13px] font-medium">Daily limits</p>
            <p className="text-xs text-fg-3">New people a day per workspace. Owners pick their own number up to the maximum; this applies to managed sending and own mailboxes alike.</p>
            {owner ? (
              <ActionForm action={saveOutreachLimits} submit="Save limits" pending="Saving…">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Default">
                    <input name="default" type="number" min={1} max={100} defaultValue={o.limits.default} className={inputClass} />
                  </Field>
                  <Field label="Maximum">
                    <input name="max" type="number" min={1} max={100} defaultValue={o.limits.max} className={inputClass} />
                  </Field>
                </div>
              </ActionForm>
            ) : (
              <p className="text-[13px]">
                Default {o.limits.default} · maximum {o.limits.max}
              </p>
            )}
            <p className="text-xs text-fg-3">
              Own mailbox options shown to customers: Gmail {options.gmail ? "on" : "off (GOOGLE_CLIENT_ID/SECRET)"} · Outlook {options.outlook ? "on" : "off (MICROSOFT_CLIENT_ID/SECRET)"}.
            </p>
          </Card>
        </div>

        <Card className="overflow-hidden">
          <div className="border-b border-line px-4 py-3">
            <p className="text-[13px] font-medium">Mailbox pool</p>
            <p className="text-xs text-fg-3">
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
                    <p className="flex min-w-0 flex-1 basis-60 items-center gap-2 text-[13px] font-medium">
                      <span className="truncate font-mono">{m.address}</span>
                      <Pill tone={STATUS_TONE[m.status]}>{m.status}</Pill>
                      {m.status !== "retired" ? m.connected ? <Pill tone="good">Connected</Pill> : <Pill tone="warn">Not connected yet</Pill> : null}
                    </p>
                    <p className="tnum text-xs text-fg-2">
                      Stage {m.warmup_stage} · cap {poolMailboxCap(m)}/day{m.health.measured_limit !== undefined ? ` · measured ${m.health.measured_limit}` : ""} · today {m.health.sent_today ?? m.sent_today}
                    </p>
                    <p className="tnum text-xs text-fg-2">
                      7 days: {m.sent_7d} sent · {pct(m.bounced_7d, m.sent_7d)} bounced · {pct(m.opted_out_7d, m.sent_7d)} opted out · {m.replied_7d} replies
                    </p>
                  </div>
                  {m.status_reason ? <p className="text-xs text-fg-3">{m.status_reason}</p> : null}
                  {m.last_error ? <p className="text-xs text-red">{m.last_error}</p> : null}
                  {m.health.paused_by_provider ? <p className="text-xs text-red">The provider is refusing mail from this box today.</p> : null}
                  {owner ? (
                    <details>
                      <summary className="w-fit cursor-pointer list-none rounded-md px-1.5 py-0.5 text-xs text-fg-3 hover:bg-surface hover:text-fg">Edit</summary>
                      <MailboxForm m={m} />
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="grid items-start gap-6 lg:grid-cols-2">
          {owner ? (
            <Card className="p-4">
              <p className="mb-1 text-[13px] font-medium">Add a sending mailbox</p>
              <p className="mb-3 text-xs text-fg-3">
                Use a mailbox on a dedicated sending domain (not climbos.app itself), with SPF, DKIM and DMARC set up, and an app password. The bridge checks it with an SMTP login.
              </p>
              <MailboxForm />
            </Card>
          ) : null}

          <Card className="flex flex-col gap-3 p-4">
            <p className="text-[13px] font-medium">Platform suppression list</p>
            <p className="text-xs text-fg-3">
              No climbOS outreach emails these addresses or domains, from any workspace or mailbox. Opt-outs and bounces from managed sending land here automatically.
            </p>
            <ActionForm action={addPlatformSuppression} inline size="sm" variant="secondary" submit="Add" pending="Adding…" className="justify-start">
              <input name="value" required placeholder="person@example.com or example.com" className={`${inputClass} h-7 max-w-56 flex-1 text-xs`} />
              <input name="reason" placeholder="Reason (optional)" className={`${inputClass} h-7 max-w-40 flex-1 text-xs`} />
            </ActionForm>
            {o.suppressions.length ? (
              <ul className="flex flex-col text-xs">
                {o.suppressions.map((s) => (
                  <li key={s.value} className="flex items-center justify-between gap-2 border-b border-line py-1.5 last:border-0">
                    <span className="min-w-0 truncate">
                      <span className="font-mono">{s.value}</span> <span className="text-fg-3">· {s.source.replace("_", " ")}{s.reason ? ` · ${s.reason}` : ""}</span>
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
              <p className="text-xs text-fg-3">Nothing on it yet.</p>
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
      <div className="grid gap-3 sm:grid-cols-2">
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
          <input name="daily_cap" type="number" min={1} max={200} defaultValue={m?.daily_cap ?? 30} className={inputClass} />
        </Field>
        <Field label="Warm-up stage">
          <select name="warmup_stage" defaultValue={String(m?.warmup_stage ?? 1)} className={inputClass}>
            {WARMUP_STAGE_CAPS.map((c, i) => (
              <option key={c} value={i + 1}>
                Stage {i + 1} ({c} a day)
              </option>
            ))}
          </select>
        </Field>
        <Field label="Status">
          <select name="status" defaultValue={m?.status ?? "active"} className={inputClass}>
            <option value="active">Active</option>
            <option value="paused">Paused (finishes open threads, starts none)</option>
            <option value="retired">Retired</option>
          </select>
        </Field>
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer text-fg-3">Not Google Workspace? Server settings</summary>
        <div className="mt-2 grid gap-3 sm:grid-cols-4">
          <Field label="SMTP host">
            <input name="smtp_host" defaultValue={m?.smtp_host ?? ""} placeholder="smtp.gmail.com" className={inputClass} />
          </Field>
          <Field label="SMTP port">
            <input name="smtp_port" type="number" min={1} max={65535} defaultValue={m?.smtp_port ?? ""} placeholder="587" className={inputClass} />
          </Field>
          <Field label="IMAP host">
            <input name="imap_host" defaultValue={m?.imap_host ?? ""} placeholder="imap.gmail.com" className={inputClass} />
          </Field>
          <Field label="IMAP port">
            <input name="imap_port" type="number" min={1} max={65535} defaultValue={m?.imap_port ?? ""} placeholder="993" className={inputClass} />
          </Field>
        </div>
      </details>
    </ActionForm>
  );
}
