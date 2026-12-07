"use client";

import { minuteLabel, OWN_DAILY_MAX, warmupStage } from "@climbos/outreach";
import { useId, useState, useTransition } from "react";
import { removeMailbox, setWarmup, startPlacementTest, updateMailbox } from "@/app/outreach-mailbox-actions";
import { AutoFieldFrame, AutoText, useAutosave } from "@/components/autosave";
import { Button, ButtonLink, Checkbox, Combobox, ConfirmDialog, NumberInput, Pill, Switch, TimePicker, toast, useConfirm, type ComboboxOption } from "@/components/ui";
import type { SaveResult } from "@/lib/autosave";
import { HealthCell, mailboxState, providerLabel, type MailboxRow, type WarmupStats } from "./mailboxes-view";
import { Sheet } from "./sheet";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The words an owner agrees to when switching warm-up on. Sent to the database word for word and kept. */
export const WARMUP_CONSENT =
  "climbOS sends and receives a few short, ordinary emails a day between this mailbox and your team's other mailboxes that also have warm-up on (and any warm-up seed mailboxes your Admin added). " +
  "It opens them, marks some as important, moves any that land in spam back to the inbox, and replies to some, so mail providers learn your mailbox sends wanted email. " +
  "Warm-up emails never go to anyone outside your team, never link to your website or mention your business, and never show in your Unibox. You can switch it off at any time.";

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h! * 60 + m! : null;
};

export function MailboxSheet({
  slug,
  role,
  mailbox: m,
  warmup,
  dailyMax,
  timeZones,
  open,
  onOpenChange,
}: {
  slug: string;
  role: "owner" | "editor" | "viewer";
  mailbox: MailboxRow;
  warmup: WarmupStats | null;
  dailyMax: number;
  timeZones: ComboboxOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const canEdit = role !== "viewer";
  const state = mailboxState(m);
  const managed = m.source === "managed";
  const save = (key: string) => (v: unknown): Promise<SaveResult> => updateMailbox(slug, m.id, { [key]: v });

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={m.address}
      description={`${providerLabel(m)}${m.sender_name ? `, sending as ${m.sender_name}` : ""}`}
      footer={
        <>
          {canEdit ? (
            <Button
              variant="secondary"
              disabled={pending || m.status === "error"}
              onClick={() =>
                start(async () => {
                  const r = await startPlacementTest(slug, m.id);
                  toast("error" in r ? r.error : (r.message ?? "Test started"), { tone: "error" in r ? "error" : "success" });
                })
              }
            >
              Run a placement test
            </Button>
          ) : null}
          {role === "owner" ? (
            <Button
              variant="danger"
              disabled={pending}
              onClick={async () => {
                const ok = await confirm({
                  title: managed ? `Stop using ${m.address}?` : `Remove ${m.address}?`,
                  body: managed
                    ? "Campaigns stop sending from it, and people it was writing to continue from your other mailboxes. Its replies stay in the Unibox. It goes back to climbOS's pool of sending mailboxes."
                    : "Campaigns stop sending from it, and people it was writing to continue from your other mailboxes. Its replies stay in the Unibox. You can connect it again later.",
                  confirmLabel: managed ? "Stop using it" : "Remove mailbox",
                  destructive: true,
                });
                if (!ok) return;
                start(async () => {
                  const r = await removeMailbox(slug, m.id);
                  if ("error" in r) toast(r.error, { tone: "error" });
                  else {
                    toast(managed ? `${m.address} went back to climbOS's pool` : `${m.address} removed`, { tone: "success" });
                    onOpenChange(false);
                  }
                });
              }}
            >
              {managed ? "Stop using this mailbox" : "Remove mailbox"}
            </Button>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-6">
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={state.tone}>{state.label}</Pill>
            <HealthCell score={m.health_score} />
          </div>
          {m.status === "error" ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-card bg-red-soft px-3 py-2.5 text-ui text-red">
              <span>{m.status_reason ?? `${m.provider === "gmail" ? "Gmail" : "Outlook"} needs you to sign in again.`}</span>
              {role === "owner" && !managed ? (
                <ButtonLink href={`/api/connections/mailbox/${m.provider}/start?ws=${encodeURIComponent(slug)}`} variant="secondary" size="sm">
                  Sign in again
                </ButtonLink>
              ) : null}
            </div>
          ) : m.status_reason ? (
            <p className="rounded-card bg-amber-soft px-3 py-2.5 text-ui text-amber">{m.status_reason}</p>
          ) : null}
          {m.status !== "error" && !managed && !m.capabilities.includes("read") ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-card bg-surface-2 px-3 py-2.5 text-ui text-fg-2">
              <span>Sign in again to see replies in the Unibox.</span>
              {role === "owner" ? (
                <ButtonLink href={`/api/connections/mailbox/${m.provider}/start?ws=${encodeURIComponent(slug)}`} variant="secondary" size="sm">
                  Sign in again
                </ButtonLink>
              ) : null}
            </div>
          ) : null}
          {m.status !== "error" && !managed && !m.capabilities.includes("calendar") ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-card bg-surface-2 px-3 py-2.5 text-ui text-fg-2">
              <span>{role === "owner" ? "Allow calendar so booked meetings mark leads Meeting booked." : "An Owner or Admin can allow calendar so booked meetings show here."}</span>
              {role === "owner" ? (
                <ButtonLink href={`/api/connections/mailbox/${m.provider}/start?ws=${encodeURIComponent(slug)}`} variant="secondary" size="sm">
                  Allow calendar
                </ButtonLink>
              ) : null}
            </div>
          ) : null}
          <HealthBreakdown m={m} />
        </section>

        <section className="flex flex-col gap-4">
          <h2 className="text-ui font-semibold text-fg">Sending</h2>
          <NumberField label="Cold emails a day" hint={`At most ${dailyMax} at launch. Follow-ups count too.`} initial={m.daily_limit} min={1} max={dailyMax} save={save("daily_limit")} disabled={!canEdit} />
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField label="Minutes between emails" initial={m.min_gap_minutes} min={1} max={240} save={save("min_gap_minutes")} disabled={!canEdit} />
            <NumberField label="Random extra wait (minutes)" initial={m.random_gap_minutes} min={0} max={120} save={save("random_gap_minutes")} disabled={!canEdit} />
          </div>
          <DaysField initial={m.send_days} save={save("send_days")} disabled={!canEdit} />
          <HoursField start={m.send_start_minute} end={m.send_end_minute} save={(patch) => updateMailbox(slug, m.id, patch)} disabled={!canEdit} />
          <TimeZoneField initial={m.time_zone ?? ""} options={timeZones} save={save("time_zone")} disabled={!canEdit} />
          <AutoText label="Sender name" hint="The name people see. Your business name is used when empty." initial={m.sender_name ?? ""} save={(v) => save("sender_name")(v)} maxLength={120} disabled={!canEdit} />
          <AutoText label="Signature (optional)" hint="Added under every email from this mailbox, before your postal address." initial={m.signature ?? ""} save={(v) => save("signature")(v)} multiline rows={3} maxLength={2000} disabled={!canEdit} />
          <AutoText
            label="Tags (optional)"
            hint="Separate with commas, e.g. UK, sales."
            initial={m.tags.join(", ")}
            save={(v) => save("tags")(v.split(",").map((t) => t.trim()).filter(Boolean))}
            maxLength={330}
            disabled={!canEdit}
          />
        </section>

        <WarmupSection slug={slug} role={role} m={m} stats={warmup} />
      </div>
    </Sheet>
  );
}

function HealthBreakdown({ m }: { m: MailboxRow }) {
  const parts = m.health?.parts ?? [];
  if (m.health_score === null) return <p className="text-xs text-fg-2">Health shows once this mailbox has sent for a day or so.</p>;
  if (!parts.length) return <p className="text-xs text-fg-2">Nothing is holding this mailbox back.</p>;
  return (
    <div className="rounded-card bg-surface-2 px-3 py-2.5">
      <p className="mb-1.5 text-xs font-medium text-fg-2">What lowers the score</p>
      <dl className="flex flex-col gap-1 text-ui">
        {parts.map((p) => (
          <div key={p.key} className="flex items-center justify-between gap-3">
            <dt className="text-fg">{p.label}</dt>
            <dd className="tabular-nums text-fg-2">−{p.points}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function NumberField({ label, hint, initial, min, max, save, disabled }: { label: string; hint?: string; initial: number; min: number; max: number; save: (v: number) => Promise<SaveResult>; disabled?: boolean }) {
  const id = useId();
  const auto = useAutosave<number>({ initial, save, validate: (v) => (!Number.isInteger(v) || v < min || v > max ? `Pick a whole number from ${min} to ${max}.` : null) });
  return (
    <AutoFieldFrame label={label} htmlFor={id} hint={hint} state={auto.state} onRetry={() => void auto.retry()}>
      <NumberInput id={id} defaultValue={initial} min={min} max={max} disabled={disabled} stepper onValueChange={(v) => v !== null && auto.change(v)} />
    </AutoFieldFrame>
  );
}

function DaysField({ initial, save, disabled }: { initial: number[]; save: (v: number[]) => Promise<SaveResult>; disabled?: boolean }) {
  const [days, setDays] = useState<number[]>(initial);
  const auto = useAutosave<number[]>({ initial, save, delay: 300, validate: (v) => (v.length ? null : "Pick at least one day.") });
  return (
    <AutoFieldFrame label="Sending days" state={auto.state} onRetry={() => void auto.retry()}>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {DAYS.map((d, i) => (
          <Checkbox
            key={d}
            label={d}
            checked={days.includes(i + 1)}
            disabled={disabled}
            onCheckedChange={(c) => {
              const next = c ? [...new Set([...days, i + 1])].sort() : days.filter((x) => x !== i + 1);
              setDays(next);
              auto.change(next);
            }}
          />
        ))}
      </div>
    </AutoFieldFrame>
  );
}

function HoursField({ start, end, save, disabled }: { start: number; end: number; save: (patch: Record<string, unknown>) => Promise<SaveResult>; disabled?: boolean }) {
  const [v, setV] = useState({ start, end });
  const auto = useAutosave<{ start: number; end: number }>({
    initial: { start, end },
    delay: 300,
    save: (x) => save({ send_start_minute: x.start, send_end_minute: x.end }),
    validate: (x) => (x.end <= x.start ? "Sending has to end after it starts." : null),
  });
  return (
    <AutoFieldFrame label="Sending hours" hint="In the mailbox's time zone. Campaigns also follow each person's own working hours." state={auto.state} onRetry={() => void auto.retry()}>
      <div className="grid grid-cols-2 gap-2">
        <TimePicker
          aria-label="Start"
          value={minuteLabel(v.start)}
          disabled={disabled}
          onValueChange={(t) => {
            const m = toMinutes(t);
            if (m === null) return;
            const next = { ...v, start: m };
            setV(next);
            auto.change(next);
          }}
        />
        <TimePicker
          aria-label="End"
          value={v.end >= 1440 ? "23:59" : minuteLabel(v.end)}
          disabled={disabled}
          onValueChange={(t) => {
            const m = toMinutes(t);
            if (m === null) return;
            const next = { ...v, end: m === 1439 ? 1440 : m };
            setV(next);
            auto.change(next);
          }}
        />
      </div>
    </AutoFieldFrame>
  );
}

function TimeZoneField({ initial, options, save, disabled }: { initial: string; options: ComboboxOption[]; save: (v: string | null) => Promise<SaveResult>; disabled?: boolean }) {
  const id = useId();
  const auto = useAutosave<string>({ initial, delay: 0, save: (v) => save(v || null) });
  return (
    <AutoFieldFrame label="Time zone" htmlFor={id} hint="Empty means your business's time zone." state={auto.state} onRetry={() => void auto.retry()}>
      <Combobox id={id} options={options} defaultValue={initial} clearable disabled={disabled} placeholder="Your business's time zone" onValueChange={(v) => void auto.commit(v)} />
    </AutoFieldFrame>
  );
}

// ---------------------------------------------------------------------------
// Warm-up
// ---------------------------------------------------------------------------

function WarmupSection({ slug, role, m, stats }: { slug: string; role: "owner" | "editor" | "viewer"; m: MailboxRow; stats: WarmupStats | null }) {
  const [asking, setAsking] = useState(false);
  const [slow, setSlow] = useState(m.warmup_slow);
  const [pending, start] = useTransition();
  const owner = role === "owner";
  const w = warmupStage(
    {
      available: stats?.available === true,
      enabled: m.warmup_enabled,
      canModify: stats?.can_modify ?? m.capabilities.includes("modify"),
      needsSignIn: m.status === "error",
      partners: stats?.partners ?? 0,
      startedAt: m.warmup_started_at ? new Date(m.warmup_started_at) : null,
      slow: m.warmup_slow,
      target: m.warmup_target,
      delivered14d: (stats?.inbox_14d ?? 0) + (stats?.spam_14d ?? 0),
      spam14d: stats?.spam_14d ?? 0,
    },
    new Date(),
  );
  if (!stats?.available) {
    return (
      <section className="flex flex-col gap-1">
        <h2 className="text-ui font-semibold text-fg">Warm-up</h2>
        <p className="text-ui text-fg-2">{w.next}</p>
      </section>
    );
  }
  const delivered = stats.inbox_14d + stats.spam_14d;
  const run = (enabled: boolean, opts: { consent?: string; slow?: boolean; target?: number } = {}) =>
    start(async () => {
      const r = await setWarmup(slug, m.id, enabled, opts);
      if ("error" in r) toast(r.error, { tone: "error" });
      else toast(r.message ?? "Saved", { tone: "success" });
    });

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-ui font-semibold text-fg">Warm-up</h2>
        <Pill tone={w.tone}>{w.label}</Pill>
      </div>
      {!m.warmup_enabled ? (
        <>
          <p className="text-ui text-fg-2">Your team&apos;s mailboxes warm each other up, so providers trust this one before it sends campaigns.</p>
          {owner ? (
            <Button variant="secondary" className="self-start" disabled={pending} onClick={() => setAsking(true)}>
              Switch on warm-up
            </Button>
          ) : (
            <p className="text-xs text-fg-2">Only an Owner or Admin can switch warm-up on.</p>
          )}
          <ConfirmDialog
            open={asking}
            onOpenChange={setAsking}
            title="Switch on warm-up for this mailbox?"
            body={WARMUP_CONSENT}
            confirmLabel="I agree, switch it on"
            onConfirm={() => run(true, { consent: WARMUP_CONSENT, slow })}
          />
        </>
      ) : (
        <>
          {w.next ? <p className="rounded-card bg-amber-soft px-3 py-2.5 text-ui text-amber">{w.next}</p> : null}
          <StepTrack day={w.day} of={w.of} ready={w.stage === "ready"} readyAt={w.readyAt} />
          <WarmupChart daily={stats.daily} />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-ui">
            <dt className="text-fg-2">Warm-up today</dt>
            <dd className="text-right tabular-nums">
              {stats.sent_today ?? 0} of about {w.planToday}
            </dd>
            <dt className="text-fg-2">Partner mailboxes</dt>
            <dd className="text-right tabular-nums">{stats.partners ?? 0}</dd>
            <dt className="text-fg-2">Sent (14 days)</dt>
            <dd className="text-right tabular-nums">{stats.sent_14d}</dd>
            <dt className="text-fg-2">Landed in inbox</dt>
            <dd className="text-right tabular-nums">{delivered ? `${Math.round((stats.inbox_14d / delivered) * 100)}%` : "–"}</dd>
            <dt className="text-fg-2">Saved from spam</dt>
            <dd className="text-right tabular-nums">{stats.saved_14d}</dd>
            <dt className="text-fg-2">Replies received</dt>
            <dd className="text-right tabular-nums">{stats.replies_14d}</dd>
          </dl>
          <p className="text-xs text-fg-2">
            At most {stats.daily_max ?? OWN_DAILY_MAX} a day, and {stats.pair_daily_cap ?? 4} a day to any one partner. Warm-up only writes to your team&apos;s own mailboxes.
          </p>
          {owner ? (
            <div className="flex flex-col gap-3 border-t border-line pt-3">
              <Switch
                label="Slow ramp"
                description="Adds one warm-up email a day instead of two. Good for a new mailbox."
                checked={slow}
                disabled={pending}
                onCheckedChange={(c) => {
                  setSlow(c);
                  run(true, { slow: c });
                }}
              />
              <NumberField
                label="Warm-up emails a day, at most"
                initial={Math.min(m.warmup_target, OWN_DAILY_MAX)}
                min={5}
                max={OWN_DAILY_MAX}
                save={async (v) => {
                  const r = await setWarmup(slug, m.id, true, { target: v });
                  return "error" in r ? { error: r.error } : { ok: true };
                }}
              />
              <Button variant="ghost" className="self-start" disabled={pending} onClick={() => run(false)}>
                Switch off warm-up
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

function StepTrack({ day, of, ready, readyAt }: { day: number; of: number; ready: boolean; readyAt: Date | null }) {
  const when = readyAt ? readyAt.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : null;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-ui text-fg">{ready ? "Warmed up. It's ready to send campaigns." : `Warming up: ${day} of ${of} days.${when ? ` Ready to send around ${when}.` : ""}`}</p>
      <div className="flex gap-[3px]" role="img" aria-label={`Day ${Math.min(day, of)} of ${of}`}>
        {Array.from({ length: of }, (_, i) => (
          <span
            key={i}
            className={`h-1.5 flex-1 rounded-full ${i < day - 1 || ready ? "bg-leaf" : i === day - 1 ? "bg-leaf ring-2 ring-sage/30" : "border border-line-3"}`}
          />
        ))}
      </div>
    </div>
  );
}

/** Warm-up emails sent (bars) and the share that landed in the inbox (line), the last 14 days. */
function WarmupChart({ daily }: { daily: WarmupStats["daily"] }) {
  const days = daily.slice(-14);
  if (!days.length) return <p className="text-xs text-fg-2">The chart fills in after the first day.</p>;
  const W = 420;
  const H = 96;
  const max = Math.max(1, ...days.map((d) => d.sent));
  const bw = W / days.length;
  const pts = days.map((d, i) => {
    const delivered = d.inbox + d.spam;
    return delivered ? `${i * bw + bw / 2},${H - (d.inbox / delivered) * (H - 8) - 4}` : null;
  });
  return (
    <figure className="flex flex-col gap-1">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-24 w-full" role="img" aria-label="Warm-up emails sent each day, and the share that landed in the inbox">
        {days.map((d, i) => (
          <rect key={d.day} x={i * bw + bw * 0.2} width={bw * 0.6} y={H - (d.sent / max) * (H - 8)} height={(d.sent / max) * (H - 8)} rx={2} className="fill-fg-3/40" />
        ))}
        <polyline points={pts.filter(Boolean).join(" ")} fill="none" className="stroke-leaf" strokeWidth={2} strokeLinejoin="round" />
      </svg>
      <figcaption className="flex gap-4 text-xs text-fg-2">
        <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-fg-3/60" aria-hidden /> Warm-up emails sent</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-leaf" aria-hidden /> Landed in inbox</span>
      </figcaption>
    </figure>
  );
}
