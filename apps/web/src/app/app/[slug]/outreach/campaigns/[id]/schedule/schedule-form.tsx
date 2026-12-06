"use client";

import { useState } from "react";
import type { CampaignSettings } from "@climbos/outreach";
import { saveMailboxes, saveSettings } from "@/app/outreach-campaign-actions";
import { Card, Checkbox, Combobox, NumberInput, Switch, TimePicker, type ComboboxOption } from "@/components/ui";
import { AutoFieldFrame, SaveStatus, useAutosave } from "@/components/autosave";

const DAYS = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [7, "Sun"],
] as const;

const toTime = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const toMinutes = (t: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

type Schedule = NonNullable<CampaignSettings["schedule"]>;
type Box = { id: string; address: string; provider: string; status: string; daily_limit: number };

/** When the campaign sends, how many new people a day, and from which mailboxes. Saves as you change it. */
export function ScheduleForm({
  slug,
  id,
  settings,
  mailboxIds,
  mailboxes,
  zones,
  businessZone,
  readOnly,
  mailboxesLocked = false,
}: {
  slug: string;
  id: string;
  settings: CampaignSettings;
  mailboxIds: string[] | null;
  mailboxes: Box[];
  zones: ComboboxOption[];
  businessZone: string | null;
  readOnly: boolean;
  /** A running campaign keeps the mailboxes it was approved with. */
  mailboxesLocked?: boolean;
}) {
  const initial: Schedule = { days: [1, 2, 3, 4, 5], start_minute: 540, end_minute: 1020, time_zone: businessZone, recipient_time: true, ...(settings.schedule ?? {}) };
  const [sched, setSched] = useState<Schedule>(initial);
  const auto = useAutosave<Schedule>({
    initial,
    delay: 400,
    validate: (v) => (!v.days?.length ? "Pick at least one sending day." : (v.end_minute ?? 0) <= (v.start_minute ?? 0) ? "Sending has to end after it starts." : null),
    save: async (v) => {
      const r = await saveSettings(slug, id, { schedule: { ...v, time_zone: v.time_zone || null } });
      return r.ok ? { ok: true } : { error: r.error };
    },
  });
  const set = (patch: Partial<Schedule>) => {
    const next = { ...sched, ...patch };
    setSched(next);
    void auto.commit(next);
  };

  const [limit, setLimit] = useState<number | null>(settings.daily_limit ?? null);
  const limitAuto = useAutosave<number | null>({
    initial: settings.daily_limit ?? null,
    validate: (v) => (v !== null && (v < 1 || v > 5000) ? "Pick 1 to 5,000, or leave it empty for no campaign limit." : null),
    save: async (v) => {
      const r = await saveSettings(slug, id, { daily_limit: v });
      return r.ok ? { ok: true } : { error: r.error };
    },
  });

  const [picked, setPicked] = useState<string[] | null>(mailboxIds);
  const boxAuto = useAutosave<string[] | null>({
    initial: mailboxIds,
    delay: 300,
    validate: (v) => (v && !v.length ? "Pick at least one mailbox." : null),
    save: async (v) => {
      const r = await saveMailboxes(slug, id, v);
      return r.ok ? { ok: true } : { error: r.error };
    },
  });
  const all = picked === null;
  const toggleBox = (boxId: string, on: boolean) => {
    const base = picked ?? mailboxes.map((m) => m.id);
    const next = on ? [...new Set([...base, boxId])] : base.filter((x) => x !== boxId);
    setPicked(next);
    void boxAuto.commit(next);
  };
  const perDay = mailboxes.filter((m) => all || picked!.includes(m.id)).reduce((s, m) => s + m.daily_limit, 0);

  return (
    <div className="flex flex-col gap-6">
      <Card className="flex flex-col gap-4 p-4">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-body font-semibold">Sending hours</h3>
          <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
        </div>
        <fieldset className="flex flex-col gap-2" disabled={readOnly}>
          <legend className="mb-1.5 text-ui font-medium">Days</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {DAYS.map(([n, label]) => (
              <Checkbox
                key={n}
                label={label}
                checked={sched.days?.includes(n) ?? false}
                disabled={readOnly}
                onCheckedChange={(on) => set({ days: on ? [...new Set([...(sched.days ?? []), n])].sort() : (sched.days ?? []).filter((d) => d !== n) })}
              />
            ))}
          </div>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className="text-ui font-medium">From</span>
            <TimePicker aria-label="Start time" value={toTime(sched.start_minute ?? 540)} disabled={readOnly} onValueChange={(t) => toMinutes(t) !== null && set({ start_minute: toMinutes(t)! })} />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-ui font-medium">Until</span>
            <TimePicker aria-label="End time" value={toTime(sched.end_minute ?? 1020)} disabled={readOnly} onValueChange={(t) => toMinutes(t) !== null && set({ end_minute: toMinutes(t) || 1440 })} />
          </label>
        </div>
        <label className="flex flex-col gap-1.5">
          <span className="text-ui font-medium">Time zone</span>
          <Combobox aria-label="Time zone" options={zones} value={sched.time_zone ?? ""} disabled={readOnly} placeholder="Your business's time zone" onValueChange={(v) => set({ time_zone: v || null })} />
        </label>
        <Switch
          checked={sched.recipient_time !== false}
          disabled={readOnly}
          onCheckedChange={(v) => set({ recipient_time: v })}
          label="Send in each person's own working hours when we know where they are"
          description="People in other time zones get your email during their day, inside the hours above."
        />
        {auto.state.status === "invalid" ? <p role="alert" className="text-xs text-red">{auto.state.message}</p> : null}
      </Card>

      <Card className="flex flex-col gap-4 p-4">
        <AutoFieldFrame label="New people a day (optional)" hint="Across all the campaign's mailboxes. Each mailbox's own daily limit also applies." state={limitAuto.state} onRetry={() => void limitAuto.retry()}>
          <NumberInput
            aria-label="New people a day"
            value={limit}
            min={1}
            max={5000}
            disabled={readOnly}
            placeholder="No campaign limit"
            className="w-40"
            onValueChange={(v) => {
              setLimit(v);
              limitAuto.change(v);
            }}
          />
        </AutoFieldFrame>
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-body font-semibold">Send from</h3>
          <SaveStatus state={boxAuto.state} onRetry={() => void boxAuto.retry()} />
        </div>
        {!mailboxes.length ? (
          <p className="text-ui text-fg-2">Connect a mailbox in Outreach › Mailboxes first.</p>
        ) : (
          <>
            <Switch
              checked={all}
              disabled={readOnly || mailboxesLocked}
              onCheckedChange={(v) => {
                const next = v ? null : mailboxes.map((m) => m.id);
                setPicked(next);
                void boxAuto.commit(next);
              }}
              label="Every mailbox that can send"
              description="Mailboxes take turns. Each person's follow-ups come from the mailbox that wrote to them first."
            />
            <ul className="flex flex-col gap-2">
              {mailboxes.map((m) => (
                <li key={m.id}>
                  <Checkbox
                    label={m.address}
                    description={`${m.provider === "gmail" ? "Gmail" : "Outlook"}, up to ${m.daily_limit} a day${m.status !== "active" ? ` (${m.status === "paused" ? "paused" : m.status === "warming" ? "warming up" : "needs you to sign in again"})` : ""}`}
                    checked={all || picked!.includes(m.id)}
                    disabled={readOnly || mailboxesLocked || all}
                    onCheckedChange={(on) => toggleBox(m.id, on)}
                  />
                </li>
              ))}
            </ul>
            <p className="tnum text-xs text-fg-2">Together up to about {perDay.toLocaleString("en-GB")} emails a day.</p>
            {mailboxesLocked ? <p className="text-xs text-fg-2">The mailboxes stay as approved while the campaign runs.</p> : null}
            {boxAuto.state.status === "invalid" ? <p role="alert" className="text-xs text-red">{boxAuto.state.message}</p> : null}
          </>
        )}
      </Card>
    </div>
  );
}
