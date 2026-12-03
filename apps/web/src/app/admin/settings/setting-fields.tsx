"use client";

import { useId, useState, useTransition, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { FormState } from "@/app/actions";
import { saveAllSendingLimits, saveSetting } from "@/app/admin-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import type { SaveResult } from "@/lib/autosave";
// Direct imports, not the @/components/ui barrel: a client component that imports the barrel loads far more than it uses.
import { Button } from "@/components/ui";
import { Switch } from "@/components/ui/choices";
import { Disclosure } from "@/components/ui/disclosure";
import { useConfirm, type ConfirmOptions } from "@/components/ui/confirm";
import { NumberInput } from "@/components/ui/number-input";
import { inputClass, textareaClass } from "@/components/ui/styles";
import { Tooltip } from "@/components/ui/tooltip";

// Typed editors for the platform settings (design audit AM-1, UX audit
// decision 6). Every field saves itself the way the rest of Settings does
// (components/autosave.tsx: after a pause in typing, on blur, at once for a
// switch, with "Saving… / Saved / Couldn't save · Retry"); there are no Save
// buttons. Each one still saves through saveSetting (a key and a JSON
// value), so the database's checks, the audit entry and the cache expiry
// stay the same as before.

/** A setting's row: its plain name, one line of help, and the control. `rawKey` shows the key itself (Advanced only). */
export function SettingRow({
  label,
  settingKey,
  rawKey = false,
  description,
  changed,
  control,
  children,
}: {
  label: string;
  settingKey: string;
  rawKey?: boolean;
  description: string;
  changed?: string;
  control?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 px-4 py-4" data-setting={settingKey}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
          <p className="flex flex-wrap items-baseline gap-x-2 text-ui font-medium text-fg">
            {label}
            {rawKey && label !== settingKey ? <code className="font-mono text-code font-normal text-fg-2">{settingKey}</code> : null}
          </p>
          <p className="text-meta text-fg-2">{description}</p>
          {changed ? <p className="text-meta text-fg-2">{changed}</p> : null}
        </div>
        {control ? <div className="flex shrink-0 items-center gap-3 [&>[aria-live]:empty]:hidden">{control}</div> : null}
      </div>
      {children}
    </div>
  );
}

function payload(key: string, value: string) {
  const fd = new FormData();
  fd.set("key", key);
  fd.set("value", value);
  return fd;
}

const asResult = (r: FormState): SaveResult => (r?.error ? { error: r.error } : { ok: true });

/** Saves one setting's JSON value through saveSetting. */
export const saveSettingValue = async (key: string, value: unknown): Promise<SaveResult> => asResult(await saveSetting(undefined, payload(key, JSON.stringify(value))));

/** An on/off setting that saves as soon as it is switched. `confirmOn` / `confirmOff` ask first (the app's dialog). */
export function BooleanSetting({
  settingKey,
  value,
  label,
  disabled,
  confirmOn,
  confirmOff,
}: {
  settingKey: string;
  value: boolean;
  label: string;
  disabled?: boolean;
  confirmOn?: ConfirmOptions;
  confirmOff?: ConfirmOptions;
}) {
  const [on, setOn] = useState(value);
  const ask = useConfirm();
  const auto = useAutosave<boolean>({ initial: value, save: (v) => saveSettingValue(settingKey, v), onExternalChange: setOn });

  const change = async (next: boolean) => {
    const question = next ? confirmOn : confirmOff;
    if (question && !(await ask(question))) return;
    setOn(next);
    await auto.commit(next);
  };

  return (
    <div className="flex shrink-0 items-center gap-3 [&>[aria-live]:empty]:hidden">
      <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      <Switch checked={on} onCheckedChange={change} disabled={disabled} aria-label={label} />
    </div>
  );
}

const wholeIn = (min: number, max: number) => (n: number | null) =>
  n === null || !Number.isInteger(n) ? "Enter a whole number." : n < min || n > max ? `From ${min.toLocaleString("en-GB")} to ${max.toLocaleString("en-GB")}.` : null;

/** A whole-number setting that saves itself. */
export function NumberSetting({ settingKey, value, label, min = 0, max = 1_000_000, disabled }: { settingKey: string; value: number; label: string; min?: number; max?: number; disabled?: boolean }) {
  const [n, setN] = useState<number | null>(value);
  const auto = useAutosave<number | null>({ initial: value, save: (v) => saveSettingValue(settingKey, v), validate: wholeIn(min, max) });
  if (disabled) return <p className="tnum text-ui font-medium">{value.toLocaleString("en-GB")}</p>;
  const invalid = auto.state.status === "invalid" ? auto.state.message : null;
  return (
    <div className="flex flex-col items-end gap-1" onBlur={() => void auto.flush()}>
      <div className="flex items-center gap-3 [&>[aria-live]:empty]:hidden">
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
        <NumberInput
          value={n}
          onValueChange={(v) => {
            setN(v);
            auto.change(v);
          }}
          min={min}
          max={max}
          aria-label={label}
          className="w-36"
        />
      </div>
      {invalid ? (
        <span role="alert" className="text-meta text-red">
          {invalid}
        </span>
      ) : null}
    </div>
  );
}

/** Credits each plan gets every month (the web console only), one number per plan, saved together as one object. */
export function PlanNumbersSetting({ settingKey, value, plans, disabled }: { settingKey: string; value: Record<string, number>; plans: { id: string; name: string }[]; disabled?: boolean }) {
  const [numbers, setNumbers] = useState<Record<string, number>>(() => Object.fromEntries(plans.map((p) => [p.id, Number(value[p.id] ?? 0)])));
  const auto = useAutosave<Record<string, number>>({
    initial: numbers,
    save: (v) => saveSettingValue(settingKey, { ...value, ...v }),
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  return (
    <div className="flex flex-col gap-2" onBlur={() => void auto.flush()}>
      {disabled ? null : (
        <div className="flex justify-end">
          <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {plans.map((p) => (
          <label key={p.id} className="flex min-w-0 flex-col gap-1.5">
            <span className="text-ui font-medium">{p.name}</span>
            <NumberInput
              value={numbers[p.id] ?? 0}
              onValueChange={(v) => {
                const next = { ...numbers, [p.id]: v ?? 0 };
                setNumbers(next);
                auto.change(next);
              }}
              min={0}
              max={10_000_000}
              disabled={disabled}
              aria-label={`${p.name} credits a month`}
            />
          </label>
        ))}
      </div>
    </div>
  );
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A list of email addresses: tags with a remove button, and a field to add one. Each add or remove saves at once. */
export function EmailListSetting({ settingKey, value, disabled }: { settingKey: string; value: string[]; disabled?: boolean }) {
  const [emails, setEmails] = useState(value);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const auto = useAutosave<string[]>({ initial: value, save: (v) => saveSettingValue(settingKey, v), equals: (a, b) => a.join("\n") === b.join("\n") });

  const update = (next: string[]) => {
    setEmails(next);
    void auto.commit(next);
  };
  const add = () => {
    const e = draft.trim().toLowerCase();
    if (!e) return;
    if (!EMAIL.test(e)) return setProblem("Enter a full email address.");
    setProblem(null);
    setDraft("");
    if (!emails.includes(e)) update([...emails, e]);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      add();
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ul className="flex flex-wrap gap-1.5" aria-label="Emails">
          {emails.length === 0 ? <li className="text-meta text-fg-2">No emails.</li> : null}
          {emails.map((e) => (
            <li key={e} className="inline-flex h-6 items-center gap-1 rounded-chip border border-line-2 bg-surface pl-2 pr-1 text-meta text-fg">
              {e}
              {disabled ? null : (
                <Tooltip content={`Remove ${e}`}>
                  <button type="button" aria-label={`Remove ${e}`} onClick={() => update(emails.filter((x) => x !== e))} className="grid size-5 place-items-center rounded-tiny text-fg-3 hover:bg-hover hover:text-fg">
                    <span aria-hidden="true">×</span>
                  </button>
                </Tooltip>
              )}
            </li>
          ))}
        </ul>
        {disabled ? null : <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />}
      </div>
      {disabled ? null : (
        <div className="flex max-w-md flex-col gap-1">
          <div className="flex gap-2">
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKey}
              type="email"
              autoComplete="off"
              placeholder="name@company.com"
              aria-label="Add an email"
              aria-invalid={problem ? true : undefined}
              className={inputClass}
            />
            <Button type="button" variant="secondary" onClick={add} disabled={!draft.trim()}>
              Add
            </Button>
          </div>
          {problem ? (
            <p role="alert" className="text-meta text-red">
              {problem}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

const validJson = (text: string): string | null => {
  try {
    JSON.parse(text);
    return null;
  } catch {
    return "Not valid JSON yet: check the quotes, commas and brackets.";
  }
};

/** Advanced: a setting with no typed editor, as JSON that saves itself once it parses. */
export function JsonSetting({ settingKey, value, disabled }: { settingKey: string; value: unknown; disabled?: boolean }) {
  const pretty = JSON.stringify(value, null, 2);
  const [text, setText] = useState(pretty);
  const id = useId();
  const auto = useAutosave<string>({
    initial: pretty,
    save: async (t) => asResult(await saveSetting(undefined, payload(settingKey, t))),
    validate: validJson,
  });
  if (disabled) return <pre className="overflow-x-auto rounded-chip bg-surface-2 p-3 font-mono text-code text-fg-2">{pretty}</pre>;
  const invalid = auto.state.status === "invalid" ? auto.state.message : null;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-meta text-fg-2">
          Value (JSON)
        </label>
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </div>
      <textarea
        id={id}
        value={text}
        spellCheck={false}
        autoComplete="off"
        rows={Math.min(14, Math.max(3, pretty.split("\n").length))}
        aria-invalid={invalid ? true : undefined}
        onChange={(e) => {
          setText(e.target.value);
          auto.change(e.target.value);
        }}
        onBlur={() => void auto.flush()}
        className={`${textareaClass} font-mono text-code ${invalid ? "border-red" : ""}`}
      />
      {invalid ? (
        <span role="alert" className="text-meta text-red">
          {invalid}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Advanced (docs/ux-audit.md, decision 6): raw keys, settings without a typed editor (as JSON) and new keys, closed
 * until opened. The app's own disclosure, not <details>.
 */
export function AdvancedSettings({ children }: { children: ReactNode }) {
  return (
    <section className="rounded-card border border-line bg-surface" aria-label="Advanced settings">
      <Disclosure
        summary={
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-section-title">Advanced (raw settings)</span>
            <span className="truncate text-meta font-normal text-fg-2">Settings by their key, values as JSON, and new keys. For support.</span>
          </span>
        }
        className="flex flex-col"
        summaryClassName="px-4 py-4"
        panelClassName="border-t border-line"
      >
        {children}
      </Disclosure>
    </section>
  );
}

const KEY = /^[a-z][a-z0-9_]{0,62}$/;

/**
 * Advanced: a new key and its JSON value. Adding is an action, not an edit, so it has a button; using a name
 * that already exists replaces its value, which the app's dialog asks about first.
 */
export function AddSettingForm({ existing }: { existing: string[] }) {
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [state, setState] = useState<FormState>(undefined);
  const [pending, start] = useTransition();
  const ask = useConfirm();
  const ids = { key: useId(), value: useId() };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const k = key.trim();
    if (!KEY.test(k)) return setState({ error: "Use lowercase letters, numbers and underscores for the name." });
    const problem = validJson(value.trim());
    if (problem) return setState({ error: problem });
    if (
      existing.includes(k) &&
      !(await ask({ title: `Replace ${k}?`, body: "It already has a value. The new one replaces it for every workspace, and the change is in the audit log.", confirmLabel: "Replace", destructive: true }))
    ) {
      return;
    }
    start(async () => {
      const r = await saveSetting(undefined, payload(k, value.trim()));
      setState(r);
      if (!r?.error) {
        setKey("");
        setValue("");
      }
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.key} className="text-ui font-medium">
          Name
        </label>
        <input id={ids.key} value={key} onChange={(e) => setKey(e.target.value)} placeholder="max_seats_per_plan" spellCheck={false} autoComplete="off" className={`${inputClass} font-mono`} />
        <span className="text-meta text-fg-2">Lowercase letters, numbers and underscores.</span>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.value} className="text-ui font-medium">
          Value
        </label>
        <input id={ids.value} value={value} onChange={(e) => setValue(e.target.value)} placeholder='{"pro": 10}' spellCheck={false} autoComplete="off" className={`${inputClass} font-mono`} />
        <span className="text-meta text-fg-2">JSON: a number, true or false, &quot;text&quot; in quotes, or an object.</span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="secondary" size="sm" disabled={pending}>
          {pending ? "Adding…" : "Add setting"}
        </Button>
        {state?.error ? (
          <span role="alert" className="text-meta text-red">
            {state.error}
          </span>
        ) : state?.ok ? (
          <span role="status" className="text-meta text-sage">
            Added.
          </span>
        ) : null}
      </div>
    </form>
  );
}

export type SendingLimits = {
  journeyDailyCap: number;
  outreachDailyDefault: number;
  outreachDailyMax: number;
  quiet: { start: number; end: number };
};

function limitsProblem(l: SendingLimits): string | null {
  const whole = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
  if (!whole(l.journeyDailyCap, 1, 10_000)) return "Journey emails a day: a whole number from 1 to 10,000.";
  if (!whole(l.outreachDailyDefault, 1, 100) || !whole(l.outreachDailyMax, 1, 100)) return "Outreach limits: whole numbers from 1 to 100.";
  if (l.outreachDailyDefault > l.outreachDailyMax) return "The outreach default can't be more than the maximum.";
  if (!whole(l.quiet.start, 0, 23) || !whole(l.quiet.end, 0, 23)) return "Quiet hours are whole hours from 0 to 23.";
  return null;
}

/** Every daily sending limit in one card, saved together (they're checked together) as you change them. */
export function SendingLimitsCard({ limits }: { limits: SendingLimits }) {
  const [v, setV] = useState(limits);
  const auto = useAutosave<SendingLimits>({
    initial: limits,
    validate: limitsProblem,
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    save: async (l) => {
      const fd = new FormData();
      fd.set("journey_daily_cap", String(l.journeyDailyCap));
      fd.set("outreach_daily_default", String(l.outreachDailyDefault));
      fd.set("outreach_daily_max", String(l.outreachDailyMax));
      fd.set("quiet_start", String(l.quiet.start));
      fd.set("quiet_end", String(l.quiet.end));
      return asResult(await saveAllSendingLimits(undefined, fd));
    },
  });
  const set = (next: SendingLimits) => {
    setV(next);
    auto.change(next);
  };
  const num = (n: number | null) => (n === null ? Number.NaN : n);
  const invalid = auto.state.status === "invalid" ? auto.state.message : null;
  const hint = (text: string) => <span className="text-meta text-fg-2">{text}</span>;

  return (
    <section id="sending-limits" className="flex scroll-mt-6 flex-col gap-3 rounded-card border border-line bg-surface p-4" onBlur={() => void auto.flush()}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-section-title">Sending limits</h2>
          <p className="text-meta text-fg-2">A workspace can choose less where its settings allow, never more.</p>
        </div>
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="text-ui font-medium">Journey emails a day</span>
        <NumberInput min={1} max={10_000} value={v.journeyDailyCap} onValueChange={(n) => set({ ...v, journeyDailyCap: num(n) })} aria-label="Journey emails a day" />
        {hint("Per workspace, on the shared climbOS domain. 1 to 10,000.")}
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className="text-ui font-medium">Outreach to start</span>
          <NumberInput min={1} max={100} value={v.outreachDailyDefault} onValueChange={(n) => set({ ...v, outreachDailyDefault: num(n) })} aria-label="Outreach to start" />
          {hint("New people a day.")}
        </label>
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className="text-ui font-medium">Outreach maximum</span>
          <NumberInput min={1} max={100} value={v.outreachDailyMax} onValueChange={(n) => set({ ...v, outreachDailyMax: num(n) })} aria-label="Outreach maximum" />
          {hint("Up to 100.")}
        </label>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-ui font-medium">Default quiet hours</span>
        <div className="flex items-center gap-2">
          <NumberInput min={0} max={23} value={v.quiet.start} onValueChange={(n) => set({ ...v, quiet: { ...v.quiet, start: num(n) } })} aria-label="Quiet hours start" className="w-20" />
          <span className="text-ui text-fg-2">to</span>
          <NumberInput min={0} max={23} value={v.quiet.end} onValueChange={(n) => set({ ...v, quiet: { ...v.quiet, end: num(n) } })} aria-label="Quiet hours end" className="w-20" />
        </div>
        {hint("Whole hours, in each business's own time zone.")}
      </div>
      {invalid ? (
        <p role="alert" className="text-meta text-red">
          {invalid}
        </p>
      ) : null}
    </section>
  );
}
