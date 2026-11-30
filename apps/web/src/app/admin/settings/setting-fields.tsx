"use client";

import { useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import type { FormState } from "@/app/actions";
import { saveSetting } from "@/app/admin-actions";
// Direct imports, not the @/components/ui barrel: a client component that imports the barrel loads far more than it uses.
import { Button } from "@/components/ui";
import { Switch } from "@/components/ui/choices";
import { useConfirm, type ConfirmOptions } from "@/components/ui/confirm";
import { NumberInput } from "@/components/ui/number-input";
import { inputClass } from "@/components/ui/styles";
import { ActionForm } from "../action-form";

// Typed editors for the platform settings staff change most (design audit
// AM-1). Each one still saves through saveSetting (a key and a JSON value),
// so the database's checks, the audit entry and the cache expiry stay the
// same as for the raw "Add a setting" form.

/** A setting's row: its plain name, the raw key in small type, one line of help, and the control. */
export function SettingRow({ label, settingKey, description, changed, control, children }: { label: string; settingKey: string; description: string; changed?: string; control?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
          <p className="flex flex-wrap items-baseline gap-x-2 text-ui font-medium text-fg">
            {label}
            <code className="font-mono text-code font-normal text-fg-2">{settingKey}</code>
          </p>
          <p className="text-meta text-fg-2">{description}</p>
          {changed ? <p className="text-meta text-fg-2">{changed}</p> : null}
        </div>
        {control ? <div className="shrink-0">{control}</div> : null}
      </div>
      {children}
    </div>
  );
}

function payload(key: string, value: unknown) {
  const fd = new FormData();
  fd.set("key", key);
  fd.set("value", JSON.stringify(value));
  return fd;
}

/** An on/off setting that saves as soon as it is switched. `confirmOn` asks before switching it on. */
export function BooleanSetting({ settingKey, value, label, disabled, confirmOn }: { settingKey: string; value: boolean; label: string; disabled?: boolean; confirmOn?: ConfirmOptions }) {
  const [on, setOn] = useState(value);
  const [state, setState] = useState<FormState>(undefined);
  const [pending, start] = useTransition();
  const ask = useConfirm();

  const change = async (next: boolean) => {
    if (next && confirmOn && !(await ask(confirmOn))) return;
    setOn(next);
    start(async () => {
      const r = await saveSetting(undefined, payload(settingKey, next));
      setState(r);
      if (r?.error) setOn(!next);
    });
  };

  return (
    <div className="flex items-center gap-3">
      <span role="status" aria-live="polite" className={`text-meta ${state?.error ? "text-red" : "text-fg-2"}`}>
        {pending ? "Saving…" : state?.error ? state.error : on ? "On" : "Off"}
      </span>
      <Switch checked={on} onCheckedChange={change} disabled={disabled || pending} aria-label={label} />
    </div>
  );
}

/** A whole-number setting with a Save button. */
export function NumberSetting({ settingKey, value, label, min = 0, max = 1_000_000, disabled }: { settingKey: string; value: number; label: string; min?: number; max?: number; disabled?: boolean }) {
  if (disabled) return <p className="tnum text-ui font-medium">{value.toLocaleString("en-GB")}</p>;
  return (
    <ActionForm action={saveSetting} inline size="sm" variant="secondary" submit="Save" pending="Saving…" className="justify-start">
      <input type="hidden" name="key" value={settingKey} />
      <NumberInput name="value" defaultValue={value} min={min} max={max} required aria-label={label} className="w-36" />
    </ActionForm>
  );
}

/** Credits each plan gets every month, one number per plan, saved together as one object. */
export function PlanNumbersSetting({ settingKey, value, plans, disabled }: { settingKey: string; value: Record<string, number>; plans: { id: string; name: string }[]; disabled?: boolean }) {
  const [numbers, setNumbers] = useState<Record<string, number>>(() => Object.fromEntries(plans.map((p) => [p.id, Number(value[p.id] ?? 0)])));
  const fields = (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {plans.map((p) => (
        <label key={p.id} className="flex min-w-0 flex-col gap-1.5">
          <span className="text-ui font-medium">{p.name}</span>
          <NumberInput
            value={numbers[p.id] ?? 0}
            onValueChange={(v) => setNumbers((n) => ({ ...n, [p.id]: v ?? 0 }))}
            min={0}
            max={10_000_000}
            disabled={disabled}
            aria-label={`${p.name} credits a month`}
          />
        </label>
      ))}
    </div>
  );
  if (disabled) return fields;
  return (
    <ActionForm action={saveSetting} variant="secondary" size="sm" submit="Save credits" pending="Saving…">
      <input type="hidden" name="key" value={settingKey} />
      <input type="hidden" name="value" value={JSON.stringify({ ...value, ...numbers })} />
      {fields}
    </ActionForm>
  );
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A list of email addresses: tags with a remove button, and a field to add one. */
export function EmailListSetting({ settingKey, value, disabled }: { settingKey: string; value: string[]; disabled?: boolean }) {
  const [emails, setEmails] = useState(value);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const add = () => {
    const e = draft.trim().toLowerCase();
    if (!e) return;
    if (!EMAIL.test(e)) return setProblem("Enter a full email address.");
    setProblem(null);
    setDraft("");
    setEmails((list) => (list.includes(e) ? list : [...list, e]));
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      add();
    }
  };

  const tags = (
    <ul className="flex flex-wrap gap-1.5" aria-label="Emails">
      {emails.length === 0 ? <li className="text-meta text-fg-2">No emails.</li> : null}
      {emails.map((e) => (
        <li key={e} className="inline-flex h-6 items-center gap-1 rounded-chip border border-line-2 bg-surface pl-2 pr-1 text-meta text-fg">
          {e}
          {disabled ? null : (
            <button type="button" aria-label={`Remove ${e}`} onClick={() => setEmails((list) => list.filter((x) => x !== e))} className="grid size-5 place-items-center rounded-tiny text-fg-3 hover:bg-hover hover:text-fg">
              <span aria-hidden="true">×</span>
            </button>
          )}
        </li>
      ))}
    </ul>
  );
  if (disabled) return tags;
  return (
    <ActionForm action={saveSetting} variant="secondary" size="sm" submit="Save emails" pending="Saving…">
      <input type="hidden" name="key" value={settingKey} />
      <input type="hidden" name="value" value={JSON.stringify(emails)} />
      {tags}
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
          <Button type="button" variant="secondary" onClick={add}>
            Add
          </Button>
        </div>
        {problem ? (
          <p role="alert" className="text-meta text-red">
            {problem}
          </p>
        ) : null}
      </div>
    </ActionForm>
  );
}
