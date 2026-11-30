"use client";

// The run screen's input controls, built on the shared climbOS controls
// (components/ui) so no native browser UI shows. Values post under the names
// packages/runs/src/inputs.ts reads. Playbook branches add input kinds here:
// keep these component names and props stable.

import { useState, type ReactNode } from "react";
import { IconPlus } from "@/components/icons";
import { Button, Checkbox, DatePicker, FileDrop, NumberInput, RadioGroup, inputClass, useConfirm } from "@/components/ui";
import { Segmented as SegmentedControl } from "@/components/ui/segmented";

/** A choice-chip look, kept for playbook screens that show static chips. */
export const chipBase = "inline-flex min-h-7 items-center gap-1.5 rounded-control border px-2.5 py-1 text-ui text-left";

/** One of several options (radio). */
export function ChoiceGroup({ name, options, value, onChange, label }: { name: string; options: { value: string; label: string; detail?: string }[]; value: string; onChange?: (v: string) => void; label: string }) {
  const [v, setV] = useState(value);
  return (
    <RadioGroup
      name={name}
      aria-label={label}
      value={v}
      onValueChange={(next) => {
        setV(next);
        onChange?.(next);
      }}
      options={options.map((o) => ({ value: o.value, label: o.label, description: o.detail }))}
    />
  );
}

/** A row of small segmented choices (per-row decisions). */
export function Segmented({ name, options, value, label }: { name: string; options: { value: string; label: string }[]; value: string; label: string }) {
  return <SegmentedControl name={name} aria-label={label} options={options} defaultValue={value} size="sm" />;
}

/** Tick any of the options, and add your own ("dental, legal, + add"). */
export function MultiChips({ name, options, value, allowAdd, max, label }: { name: string; options: { value: string; label: string; detail?: string }[]; value: string[]; allowAdd?: boolean; max?: number; label: string }) {
  const [picked, setPicked] = useState<string[]>(value);
  const [extra, setExtra] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const all: { value: string; label: string; detail?: string }[] = [...options, ...extra.map((e) => ({ value: e, label: e }))];
  const full = max !== undefined && picked.length >= max;
  const add = () => {
    const v = draft.trim().slice(0, 80);
    if (!v || all.some((o) => o.value.toLowerCase() === v.toLowerCase())) return setDraft("");
    setExtra((x) => [...x, v]);
    if (!full) setPicked((p) => [...p, v]);
    setDraft("");
  };
  return (
    <div className="flex flex-col gap-2" role="group" aria-label={label}>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {all.map((o) => {
          const sel = picked.includes(o.value);
          return (
            <Checkbox
              key={o.value}
              name={name}
              value={o.value}
              checked={sel}
              disabled={!sel && full}
              onCheckedChange={(c) => setPicked((p) => (c ? [...p, o.value] : p.filter((x) => x !== o.value)))}
              label={o.label}
              description={o.detail}
            />
          );
        })}
      </div>
      {allowAdd ? (
        <div className="flex max-w-sm items-center gap-2">
          <input
            value={draft}
            onChange={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
            placeholder="Add another"
            aria-label={`Add to ${label.toLowerCase()}`}
            className={inputClass}
          />
          <Button type="button" variant="secondary" onClick={add}>
            <IconPlus /> Add
          </Button>
        </div>
      ) : null}
      {max !== undefined ? <p className="text-meta text-fg-2">Up to {max}.</p> : null}
    </div>
  );
}

/** A whole number, typed (no spinners). Out-of-range values snap to the nearest allowed one. */
export function NumberField({ name, value, min, max, unit, label }: { name: string; value: number; min?: number; max?: number; unit?: string; label: string }) {
  return (
    <span className="flex items-center gap-2">
      <NumberInput name={name} defaultValue={value} min={min} max={max} step={1} aria-label={label} className="w-28" />
      {unit ? <span className="text-ui text-fg-2">{unit}</span> : null}
    </span>
  );
}

/** Money the owner sets, in major units. */
export function BudgetField({ name, cents, currency, label }: { name: string; cents: number | null; currency: string; label: string }) {
  return (
    <span className="flex items-center gap-2">
      <span className="text-ui text-fg-2">{currency}</span>
      <NumberInput name={name} defaultValue={cents === null ? null : cents / 100} min={0} step={0.01} aria-label={label} className="w-32" />
    </span>
  );
}

/** A date, posted as YYYY-MM-DD. */
export function DateField({ name, value, label }: { name: string; value: string; label: string }) {
  return <DatePicker name={name} defaultValue={value} aria-label={label} className="w-44" />;
}

/** A tick the owner gives (permission). Posts "on" when ticked. */
export function Tick({ name, children }: { name: string; children: ReactNode }) {
  return <Checkbox name={name} label={<span className="text-fg-2">{children}</span>} />;
}

/** Picks a CSV and passes its text on. */
export function CsvPicker({ onFile, label }: { onFile: (f: { name: string; text: string } | null) => void; label: string }) {
  return (
    <FileDrop
      accept=".csv,text/csv"
      typeHint="CSV"
      buttonLabel={label}
      label="Drop a CSV here, or"
      onFiles={(files) => {
        const f = files[0];
        if (!f) return onFile(null);
        void f.text().then((text) => onFile({ name: f.name, text }));
      }}
    />
  );
}

/** A button that asks first, in the climbOS dialog. */
export function ConfirmButton({
  label,
  title,
  body,
  confirm,
  onConfirm,
  danger,
  disabled,
}: {
  label: ReactNode;
  title: string;
  body: ReactNode;
  confirm: string;
  onConfirm: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  const ask = useConfirm();
  return (
    <Button
      type="button"
      variant={danger ? "danger" : "secondary"}
      disabled={disabled}
      onClick={async () => {
        if (await ask({ title, body, confirmLabel: confirm, cancelLabel: "Keep it", destructive: danger })) onConfirm();
      }}
    >
      {label}
    </Button>
  );
}
