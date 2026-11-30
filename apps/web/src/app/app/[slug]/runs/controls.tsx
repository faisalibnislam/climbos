"use client";

// Small climbOS controls for the run screen, with no native browser UI:
// choices and ticks are buttons, values travel in hidden inputs named the way
// packages/runs/src/inputs.ts reads them. feat/ui-controls brings shared
// components (Select, Checkbox, RadioGroup, DatePicker, FileDrop, ConfirmDialog);
// the TODO(ui-controls) marks are where these swap over.

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { IconCheck, IconPlus, IconX } from "@/components/icons";
import { inputClass } from "@/components/ui";

/** The shared input look without its full width, for short values. */
const shortInput = inputClass.replace("w-full", "");

export const chipBase = "inline-flex min-h-7 items-center gap-1.5 rounded-[8px] border px-2.5 py-1 text-[13px] text-left";
const on = "border-leaf bg-lime-soft text-fg";
const off = "border-line-2 bg-surface text-fg-2 hover:border-line-3 hover:text-fg";

/** One of several options (radio). TODO(ui-controls): swap to <RadioGroup>. */
export function ChoiceGroup({ name, options, value, onChange, label }: { name: string; options: { value: string; label: string; detail?: string }[]; value: string; onChange?: (v: string) => void; label: string }) {
  const [v, setV] = useState(value);
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-col gap-1.5">
      <input type="hidden" name={name} value={v} />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={v === o.value}
          onClick={() => {
            setV(o.value);
            onChange?.(o.value);
          }}
          className={`${chipBase} w-full justify-start ${v === o.value ? on : off}`}
        >
          <span className={`grid size-3.5 shrink-0 place-items-center rounded-full border ${v === o.value ? "border-leaf bg-leaf" : "border-line-3"}`}>{v === o.value ? <span className="size-1.5 rounded-full bg-surface" /> : null}</span>
          <span className="min-w-0">
            <span className="block">{o.label}</span>
            {o.detail ? <span className="block text-xs text-fg-3">{o.detail}</span> : null}
          </span>
        </button>
      ))}
    </div>
  );
}

/** A row of small segmented choices (per-row decisions). TODO(ui-controls): swap to <RadioGroup variant="segmented">. */
export function Segmented({ name, options, value, label }: { name: string; options: { value: string; label: string }[]; value: string; label: string }) {
  const [v, setV] = useState(value);
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex shrink-0 rounded-[8px] border border-line-2 bg-surface p-0.5">
      <input type="hidden" name={name} value={v} />
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={v === o.value} onClick={() => setV(o.value)} className={`rounded-[6px] px-2 py-0.5 text-xs ${v === o.value ? "bg-fg text-shell" : "text-fg-2 hover:text-fg"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Tick any of the options, and add your own ("✓ dental, ✓ legal, + add"). TODO(ui-controls): swap ticks to <Checkbox>. */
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
      {picked.map((p) => (
        <input key={p} type="hidden" name={name} value={p} />
      ))}
      <div className="flex flex-wrap gap-1.5">
        {all.map((o) => {
          const sel = picked.includes(o.value);
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={sel}
              disabled={!sel && full}
              onClick={() => setPicked((p) => (sel ? p.filter((x) => x !== o.value) : [...p, o.value]))}
              className={`${chipBase} disabled:opacity-45 ${sel ? on : off}`}
            >
              <span className={`grid size-3.5 shrink-0 place-items-center rounded-[4px] border ${sel ? "border-leaf bg-leaf text-surface" : "border-line-3"}`}>{sel ? <IconCheck className="size-3" /> : null}</span>
              <span className="min-w-0">
                <span className="block">{o.label}</span>
                {o.detail ? <span className="block text-xs text-fg-3">{o.detail}</span> : null}
              </span>
            </button>
          );
        })}
      </div>
      {allowAdd ? (
        <div className="flex max-w-sm items-center gap-1.5">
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
          <button type="button" onClick={add} className={`${chipBase} h-9 ${off}`} aria-label="Add">
            <IconPlus /> Add
          </button>
        </div>
      ) : null}
      {max !== undefined ? <p className="text-xs text-fg-3">Up to {max}.</p> : null}
    </div>
  );
}

/** A whole number, typed (no spinners). */
export function NumberField({ name, value, min, max, unit, label }: { name: string; value: number; min?: number; max?: number; unit?: string; label: string }) {
  const [v, setV] = useState(String(value));
  const n = Number(v.replace(/[, ]/g, ""));
  const bad = v.trim() !== "" && (!Number.isFinite(n) || (min !== undefined && n < min) || (max !== undefined && n > max));
  return (
    <span className="flex flex-col gap-1">
      <span className="flex items-center gap-2">
        <input name={name} inputMode="numeric" value={v} onChange={(e) => setV(e.currentTarget.value.replace(/[^0-9]/g, ""))} aria-label={label} aria-invalid={bad} className={`${shortInput} w-24 tnum`} />
        {unit ? <span className="text-[13px] text-fg-3">{unit}</span> : null}
      </span>
      {bad ? <span className="text-xs text-red">Between {min ?? 0} and {max}; climbOS will use the nearest.</span> : null}
    </span>
  );
}

/** Money the owner sets, in major units. */
export function BudgetField({ name, cents, currency, label }: { name: string; cents: number | null; currency: string; label: string }) {
  const [v, setV] = useState(cents === null ? "" : (cents / 100).toFixed(2));
  return (
    <span className="flex items-center gap-2">
      <span className="text-[13px] text-fg-3">{currency}</span>
      <input name={name} inputMode="decimal" value={v} onChange={(e) => setV(e.currentTarget.value.replace(/[^0-9.]/g, ""))} aria-label={label} className={`${shortInput} w-32 tnum`} />
    </span>
  );
}

/** A date as YYYY-MM-DD. TODO(ui-controls): swap to <DatePicker>. */
export function DateField({ name, value, label }: { name: string; value: string; label: string }) {
  const [v, setV] = useState(value);
  const bad = v !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(v);
  return (
    <span className="flex flex-col gap-1">
      <input name={name} value={v} onChange={(e) => setV(e.currentTarget.value.slice(0, 10))} placeholder="YYYY-MM-DD" aria-label={label} aria-invalid={bad} inputMode="numeric" className={`${shortInput} w-36 tnum`} />
      {bad ? <span className="text-xs text-red">Use a date like 2027-03-01.</span> : null}
    </span>
  );
}

/** A tick the owner gives (permission). TODO(ui-controls): swap to <Checkbox>. */
export function Tick({ name, children }: { name: string; children: ReactNode }) {
  const [v, setV] = useState(false);
  return (
    <button type="button" role="checkbox" aria-checked={v} onClick={() => setV(!v)} className="flex items-start gap-2 text-left text-[13px] text-fg-2">
      <input type="hidden" name={name} value={v ? "on" : ""} />
      <span className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-[4px] border ${v ? "border-leaf bg-leaf text-surface" : "border-line-3 bg-surface"}`}>{v ? <IconCheck className="size-3" /> : null}</span>
      <span>{children}</span>
    </button>
  );
}

/** Picks a CSV and passes its text on. TODO(ui-controls): swap to <FileDrop>. */
export function CsvPicker({ onFile, label }: { onFile: (f: { name: string; text: string } | null) => void; label: string }) {
  const id = useId();
  const ref = useRef<HTMLInputElement>(null);
  const [name, setName] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const take = async (f: File | undefined) => {
    if (!f) return;
    setName(f.name);
    onFile({ name: f.name, text: await f.text() });
  };
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void take(e.dataTransfer.files[0]);
      }}
      className={`flex flex-wrap items-center gap-3 rounded-[8px] border border-dashed px-3 py-3 ${over ? "border-leaf bg-lime-soft" : "border-line-2 bg-surface-2"}`}
    >
      <input id={id} ref={ref} type="file" accept=".csv,text/csv" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => void take(e.currentTarget.files?.[0])} />
      <button type="button" onClick={() => ref.current?.click()} className={`${chipBase} ${off}`}>
        {name ? "Choose another file" : label}
      </button>
      <span className="text-[13px] text-fg-3">{name ?? "or drop a CSV here"}</span>
    </div>
  );
}

/** A confirmation in a climbOS dialog (never window.confirm). TODO(ui-controls): swap to <ConfirmDialog> / useConfirm. */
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
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    confirmRef.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  return (
    <>
      <button type="button" disabled={disabled} onClick={() => setOpen(true)} className={`inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-line-2 bg-surface px-3 text-[13px] font-medium shadow-xs hover:bg-surface-2 disabled:opacity-45 ${danger ? "text-red" : "text-fg"}`}>
        {label}
      </button>
      {open ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-fg/30 p-4" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div role="alertdialog" aria-modal="true" aria-labelledby={titleId} className="flex w-full max-w-md flex-col gap-3 rounded-[12px] border border-line bg-surface p-5 shadow-lg">
            <div className="flex items-start justify-between gap-3">
              <h2 id={titleId} className="text-[15px] font-medium">
                {title}
              </h2>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="rounded-[8px] p-1 text-fg-3 hover:bg-hover hover:text-fg">
                <IconX />
              </button>
            </div>
            <div className="text-[13px] leading-relaxed text-fg-2">{body}</div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} className="inline-flex h-8 items-center rounded-[8px] border border-line-2 bg-surface px-3 text-[13px] font-medium hover:bg-surface-2">
                Keep it
              </button>
              <button
                ref={confirmRef}
                type="button"
                onClick={() => {
                  setOpen(false);
                  onConfirm();
                }}
                className={`inline-flex h-8 items-center rounded-[8px] px-3 text-[13px] font-medium ${danger ? "bg-red text-white hover:opacity-90" : "bg-lime text-lime-ink hover:bg-lime-hover"}`}
              >
                {confirm}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
