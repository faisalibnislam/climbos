import type { Metadata } from "next";
import { Suspense } from "react";
import type { BlocklistConfig } from "@climbos/outreach";
import { Checkbox, Field, NumberInput, PageBody, PageHeader, PageSkeleton, Pill, Section, Select, Stat, StatGrid, inputClass } from "@/components/ui";
import { mailboxOptions } from "@/lib/outreach-mailbox";
import { createClient } from "@/lib/supabase/server";
import { ActionForm } from "../action-form";
import { num, when } from "../format";
import { isOwner } from "../gate";
import { addImapSeed, removeSeed, saveBlocklists, setWarmupSwitch, updateSeed } from "./actions";

export const metadata: Metadata = { title: "Outreach engine" };

type Seed = { id: string; provider: "gmail" | "outlook" | "yahoo"; address: string; purposes: string[]; auth: string; status: string; status_reason: string | null; daily_cap: number; last_checked_at: string | null; received_today: number };
type Overview = {
  warmup_enabled: boolean;
  managed_enabled: boolean;
  mailbox_daily_max: number;
  mailboxes: number;
  mailboxes_error: number;
  mailboxes_auto_paused: number;
  warmup_mailboxes: number;
  warmup_sent_today: number;
  sent_today: number;
  blocklists: BlocklistConfig[];
  seeds: Seed[];
};

const PURPOSE = { warmup: "Warm-up partner", placement: "Placement tests", dmarc: "DMARC reports" } as const;
const PROVIDER = { gmail: "Gmail", outlook: "Outlook", yahoo: "Yahoo" } as const;

export default function AdminOutreachEngine() {
  return (
    <>
      <PageHeader title="Outreach engine" description="Warm-up, seed mailboxes and blocklists for customers' own mailboxes." />
      <Suspense fallback={<PageSkeleton tiles={4} rows={3} />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_outreach_engine_overview");
  // A failure throws to admin/error.tsx.
  if (error || !data) throw new Error(error?.message ?? "Couldn't load the outreach engine.");
  const o = data as Overview;
  const owner = await isOwner();
  const oauth = mailboxOptions();
  return (
    <PageBody width="dashboard">
      <StatGrid count={4}>
        <Stat
          label="Connected mailboxes"
          value={num(o.mailboxes)}
          delta={o.mailboxes_error || o.mailboxes_auto_paused ? { label: `${num(o.mailboxes_error + o.mailboxes_auto_paused)} need attention`, tone: "bad" } : undefined}
        />
        <Stat label="Sent today" value={num(o.sent_today)} />
        <Stat label="Warm-up mailboxes" value={num(o.warmup_mailboxes)} />
        <Stat label="Warm-up sent today" value={num(o.warmup_sent_today)} />
      </StatGrid>
      <p className="-mt-3 text-meta text-fg-2">
        {num(o.mailboxes_error)} need a new sign-in and {num(o.mailboxes_auto_paused)} were paused automatically. Cold limit per mailbox: {o.mailbox_daily_max} a day. Warm-up is switched on per mailbox by an Owner or Admin.
      </p>

        <Section card>
          <p className="flex items-center gap-2 text-section-title">
            Warm-up <Pill tone={o.warmup_enabled ? "good" : "neutral"}>{o.warmup_enabled ? "On" : "Off"}</Pill>
          </p>
          <p className="text-meta text-fg-2">
            Own-mailbox warm-up: your team&apos;s mailboxes that an Owner or Admin switched on warm each other up, plus any warm-up seeds below. Warm-up email never goes to anyone else, and there&apos;s no paid
            pool. While it&apos;s off no warm-up email goes out. Managed sending (climbOS&apos;s own mailboxes) is separate and is {o.managed_enabled ? "on" : "off"}.
          </p>
          {owner ? (
            <ActionForm
              action={setWarmupSwitch}
              submit={o.warmup_enabled ? "Switch warm-up off" : "Switch warm-up on"}
              variant="secondary"
              size="sm"
              inline
              confirm={o.warmup_enabled ? undefined : "Switch warm-up on? Owners and Admins can then switch it on per mailbox, and those mailboxes start sending warm-up email to each other."}
            >
              <input type="hidden" name="enabled" value={o.warmup_enabled ? "" : "on"} />
            </ActionForm>
          ) : null}
        </Section>

        <Section card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-section-title">Seed mailboxes</p>
            {owner ? (
              <div className="flex gap-2">
                {oauth.gmail ? (
                  <a className="text-meta text-sage underline-offset-2 hover:underline" href="/api/admin/seed-mailbox/gmail/start">
                    Connect a Gmail seed
                  </a>
                ) : null}
                {oauth.outlook ? (
                  <a className="text-meta text-sage underline-offset-2 hover:underline" href="/api/admin/seed-mailbox/outlook/start">
                    Connect an Outlook seed
                  </a>
                ) : null}
              </div>
            ) : null}
          </div>
          <p className="text-meta text-fg-2">climbOS&apos;s own mailboxes. They receive placement tests (one per provider is enough), take part in warm-up, or receive DMARC reports. Customers never see their addresses.</p>
          {o.seeds.length ? (
            <ul className="divide-y divide-line rounded-card border border-line">
              {o.seeds.map((s) => (
                <li key={s.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-section-title [overflow-wrap:anywhere]">
                      {s.address} <span className="text-fg-2">({PROVIDER[s.provider]}, {s.auth === "imap" ? "app password" : "sign-in"})</span>
                    </p>
                    <p className="text-meta text-fg-2">
                      {s.status === "active" ? "Active" : s.status === "error" ? (s.status_reason ?? "Needs a new sign-in") : "Paused"}. {num(s.received_today)} warm-up emails today. Checked {when(s.last_checked_at)}.
                    </p>
                  </div>
                  {owner ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <ActionForm action={updateSeed} submit="Save" size="sm" variant="secondary" inline>
                        <input type="hidden" name="id" value={s.id} />
                        {(Object.keys(PURPOSE) as (keyof typeof PURPOSE)[]).map((p) => (
                          <label key={p} className="flex items-center gap-1.5 text-meta">
                            <Checkbox name={`purpose_${p}`} defaultChecked={s.purposes.includes(p)} /> {PURPOSE[p]}
                          </label>
                        ))}
                        <label className="flex items-center gap-1.5 text-meta">
                          <Checkbox name="active" defaultChecked={s.status === "active"} /> Active
                        </label>
                        <NumberInput name="daily_cap" min={0} max={500} defaultValue={s.daily_cap} aria-label="Daily cap" className="w-20" />
                      </ActionForm>
                      <ActionForm action={removeSeed} submit="Remove" size="sm" variant="danger" inline confirm={`Remove ${s.address}? Placement tests and warm-up stop using it.`}>
                        <input type="hidden" name="id" value={s.id} />
                      </ActionForm>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-meta text-fg-2">No seed mailboxes yet. Placement tests stay unavailable to customers until one is added.</p>
          )}
          {owner ? (
            <ActionForm action={addImapSeed} submit="Add Yahoo seed" size="sm" variant="secondary" className="max-w-xl">
              <p className="text-meta text-fg-2">Yahoo has no mail API for others, so its seeds use IMAP with an app password (staff only; customers never see this).</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Address">
                  <input name="address" autoComplete="off" className={inputClass} />
                </Field>
                <Field label="App password">
                  <input name="password" type="password" autoComplete="new-password" className={`${inputClass} font-mono`} />
                </Field>
              </div>
              <div className="flex flex-wrap gap-3">
                {(Object.keys(PURPOSE) as (keyof typeof PURPOSE)[]).map((p) => (
                  <label key={p} className="flex items-center gap-1.5 text-meta">
                    <Checkbox name={`purpose_${p}`} defaultChecked={p === "placement"} /> {PURPOSE[p]}
                  </label>
                ))}
              </div>
            </ActionForm>
          ) : null}
        </Section>

        <Section card>
          <p className="text-section-title">Blocklists</p>
          <p className="text-meta text-fg-2">
            Free public lists only: switch a list on once its own terms allow a business to query it for free. Spamhaus isn&apos;t used (its public mirrors are non-commercial and its paid service was declined). Domain
            lists check each sending domain; IP lists check a mailbox&apos;s own mail server where climbOS knows it, since Google and Microsoft send from shared servers.
          </p>
          <ActionForm action={saveBlocklists} submit="Save blocklists" size="sm" variant="secondary">
            <input type="hidden" name="current" value={JSON.stringify(o.blocklists)} />
            <ul className="divide-y divide-line rounded-card border border-line">
              {o.blocklists.map((b) => (
                <li key={b.id} className="flex flex-col gap-1 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-section-title">
                      {b.name} <span className="font-mono text-meta text-fg-2">{b.zone}</span>
                    </p>
                    <p className="text-meta text-fg-2">
                      {b.kind === "ip" ? "IP list" : "Domain list"}. Terms:{" "}
                      <a className="text-sage underline-offset-2 hover:underline" href={b.terms_url} target="_blank" rel="noreferrer">
                        {new URL(b.terms_url).host}
                      </a>
                      {b.terms_checked ? `, read ${b.terms_checked}` : ""}.
                    </p>
                  </div>
                  <label className="flex items-center gap-1.5 text-meta">
                    <Checkbox name={`on_${b.id}`} defaultChecked={b.enabled} disabled={!owner} /> Checked
                  </label>
                </li>
              ))}
            </ul>
            {owner ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="New list id (optional)" hint="Letters, digits and _.">
                  <input name="new_id" autoComplete="off" className={inputClass} />
                </Field>
                <Field label="Name">
                  <input name="new_name" autoComplete="off" className={inputClass} />
                </Field>
                <Field label="Checks">
                  <Select name="new_kind" defaultValue="domain" options={[{ value: "domain", label: "Domains" }, { value: "ip", label: "IP addresses" }]} />
                </Field>
                <Field label="DNS zone" hint="Use {key} where the access key goes.">
                  <input name="new_zone" autoComplete="off" className={`${inputClass} font-mono`} />
                </Field>
                <Field label="Terms page (https)">
                  <input name="new_terms" autoComplete="off" className={inputClass} />
                </Field>
                <Field label="Removal page (optional)">
                  <input name="new_removal" autoComplete="off" className={inputClass} />
                </Field>
              </div>
            ) : null}
          </ActionForm>
        </Section>
    </PageBody>
  );
}
