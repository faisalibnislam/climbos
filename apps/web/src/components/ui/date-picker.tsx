"use client";

import { Autocomplete } from "@base-ui/react/autocomplete";
import { Popover } from "@base-ui/react/popover";
import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { formatDate, parseISODate, parseTime, timeSteps, toISODate } from "./dates";
import { HiddenValue } from "./hidden-value";
import { controlHeight, itemClass, layerClass, triggerCollision, popupClass, triggerClass, triggerIconClass, type ControlSize } from "./styles";
import { IconCalendar, IconClock } from "@/components/icons";

// The calendar (react-day-picker) loads when a date picker first opens, so
// pages with date fields don't ship it up front.
const Calendar = lazy(() => import("./calendar"));
const calendarFallback = <div className="h-[316px] w-[248px]" aria-hidden="true" />;

export type DatePickerProps = {
  /** Posts "YYYY-MM-DD", like a native date input. */
  name?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** "YYYY-MM-DD" bounds. */
  min?: string;
  max?: string;
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
  /** Workspace or user time zone, used to work out "today". */
  timeZone?: string;
  locale?: string;
  clearable?: boolean;
  size?: ControlSize;
  id?: string;
  form?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  className?: string;
};

/** A date field: an input-looking trigger that opens the climbOS calendar. */
export function DatePicker({
  name,
  value: controlled,
  defaultValue = "",
  onValueChange,
  min,
  max,
  required,
  disabled,
  placeholder = "Pick a date",
  timeZone,
  locale,
  clearable = true,
  size = "md",
  id,
  form,
  className = "",
  ...aria
}: DatePickerProps) {
  const [inner, setInner] = useState(defaultValue);
  const current = controlled ?? inner;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = parseISODate(current);

  const choose = (v: string) => {
    if (controlled === undefined) setInner(v);
    onValueChange?.(v);
    setOpen(false);
  };

  return (
    <div className={`relative min-w-0 ${className}`} data-ui-control="">
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger ref={trigger} id={id} disabled={disabled} className={triggerClass(size)} data-ui-trigger="" {...aria}>
          <span className={`min-w-0 flex-1 truncate ${selected ? "tnum" : "text-fg-2"}`}>{selected ? formatDate(selected, locale) : placeholder}</span>
          <IconCalendar className={triggerIconClass} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner className={layerClass} collisionAvoidance={triggerCollision} sideOffset={4} align="start" collisionPadding={8}>
            <Popover.Popup className={`${popupClass} max-h-[var(--available-height)] overflow-y-auto p-3`} initialFocus={false} aria-label="Choose a date">
              <Suspense fallback={calendarFallback}>
                <Calendar
                  selected={selected}
                  timeZone={timeZone}
                  min={parseISODate(min)}
                  max={parseISODate(max)}
                  autoFocus
                  onSelect={(d) => choose(toISODate(d))}
                  onToday={(today) => choose(toISODate(today))}
                  onClear={clearable && !required ? () => choose("") : undefined}
                />
              </Suspense>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <HiddenValue name={name} value={current} required={required} disabled={disabled} form={form} focusTarget={trigger} missingMessage="Pick a date." />
    </div>
  );
}

export type TimePickerProps = {
  /** Posts "HH:mm" (24-hour), like a native time input. */
  name?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Minutes between suggestions. */
  step?: number;
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
  size?: ControlSize;
  id?: string;
  form?: string;
  "aria-label"?: string;
  className?: string;
};

/**
 * A time field: type any time ("9", "2:30pm", "1430") or pick one from the
 * list in 15-minute steps. Shows and posts 24-hour "HH:mm".
 */
export function TimePicker({
  name,
  value: controlled,
  defaultValue = "",
  onValueChange,
  step = 15,
  required,
  disabled,
  placeholder = "Time",
  size = "md",
  id,
  form,
  className = "",
  "aria-label": ariaLabel,
}: TimePickerProps) {
  const steps = useMemo(() => timeSteps(step), [step]);
  const [inner, setInner] = useState(defaultValue);
  const current = controlled ?? inner;
  const [text, setText] = useState(current);
  const [lastCurrent, setLastCurrent] = useState(current);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Follow outside changes to a controlled value.
  if (current !== lastCurrent) {
    setLastCurrent(current);
    setText(current);
  }

  const set = (v: string) => {
    setText(v);
    setLastCurrent(v);
    if (controlled === undefined) setInner(v);
    if (v !== current) onValueChange?.(v);
  };
  const commit = (raw: string) => {
    const t = parseTime(raw);
    if (t) set(t);
    else if (!raw.trim()) set("");
    else setText(current);
  };

  const shown = useMemo(() => {
    const q = text.trim();
    if (!q || q === current) return steps;
    const t = parseTime(q);
    const byPrefix = steps.filter((s) => s.startsWith(q) || s.startsWith(q.padStart(2, "0")));
    if (byPrefix.length) return byPrefix;
    return t ? steps.filter((s) => s.slice(0, 2) === t.slice(0, 2)) : [];
  }, [text, current, steps]);

  return (
    <div className={`relative min-w-0 ${className}`} data-ui-control="">
      <Autocomplete.Root
        items={steps}
        filteredItems={shown}
        value={text}
        onValueChange={(v) => {
          setText(v);
          if (steps.includes(v)) set(v);
        }}
        openOnInputClick
        disabled={disabled}
        onOpenChange={(o) => {
          if (!o) return;
          // Start the list at the chosen time (or 09:00), without scrolling the page.
          const target = current || "09:00";
          const scroll = (tries: number) =>
            requestAnimationFrame(() => {
              const el = list.current;
              const row = el?.querySelector<HTMLElement>(`[data-time="${target}"]`);
              if (el && row) el.scrollTop = row.offsetTop - el.clientHeight / 2 + row.offsetHeight / 2;
              else if (tries > 0) scroll(tries - 1);
            });
          scroll(5);
        }}
      >
        <div
          className={`group/trigger flex w-full items-center rounded-control border border-line-2 bg-surface hover:border-line-3 focus-within:border-sage focus-within:ring-[3px] focus-within:ring-sage/20 ${disabled ? "opacity-55" : ""} ${controlHeight[size]}`}
        >
          <Autocomplete.Input
            ref={input}
            id={id}
            placeholder={placeholder}
            aria-label={ariaLabel}
            data-ui-trigger=""
            inputMode="numeric"
            autoComplete="off"
            onBlur={() => commit(text)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !steps.includes(text)) {
                commit(text);
              }
            }}
            className={`tnum h-full min-w-0 flex-1 rounded-control bg-transparent text-fg placeholder:text-fg-3 focus:outline-none ${size === "sm" ? "pl-2.5" : "pl-3"}`}
          />
          <IconClock className={`${triggerIconClass} mr-2.5`} />
        </div>
        <Autocomplete.Portal>
          <Autocomplete.Positioner className={layerClass} sideOffset={4} align="start" collisionPadding={8}>
            <Autocomplete.Popup className={`${popupClass} w-[max(var(--anchor-width),7.5rem)]`}>
              <Autocomplete.List ref={list} className="relative max-h-[min(15rem,var(--available-height))] overflow-y-auto p-1 outline-none empty:hidden">
                {(t: string) => (
                  <Autocomplete.Item key={t} value={t} data-time={t} className={`${itemClass} tnum ${t === current ? "font-medium text-sage" : ""}`}>
                    {t}
                  </Autocomplete.Item>
                )}
              </Autocomplete.List>
            </Autocomplete.Popup>
          </Autocomplete.Positioner>
        </Autocomplete.Portal>
      </Autocomplete.Root>
      <HiddenValue name={name} value={current} required={required} disabled={disabled} form={form} focusTarget={input} missingMessage="Enter a time." />
    </div>
  );
}

/** Date and time side by side. Posts "YYYY-MM-DDTHH:mm", like a native datetime-local input. */
export function DateTimePicker({
  name,
  value: controlled,
  defaultValue = "",
  onValueChange,
  min,
  max,
  required,
  disabled,
  timeZone,
  size = "md",
  form,
  className = "",
  "aria-label": ariaLabel,
}: {
  name?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  min?: string;
  max?: string;
  required?: boolean;
  disabled?: boolean;
  timeZone?: string;
  size?: ControlSize;
  form?: string;
  className?: string;
  "aria-label"?: string;
}) {
  const [inner, setInner] = useState(defaultValue);
  const current = controlled ?? inner;
  const [date = "", time = ""] = current ? current.split("T") : [];
  const dateTrigger = useRef<HTMLElement>(null);
  const update = (d: string, t: string) => {
    const next = d ? `${d}T${(t || "09:00").slice(0, 5)}` : "";
    if (controlled === undefined) setInner(next);
    onValueChange?.(next);
  };
  return (
    <div className={`relative flex min-w-0 gap-2 ${className}`} data-ui-control="">
      <DatePicker
        value={date}
        onValueChange={(d) => update(d, time)}
        min={min?.slice(0, 10)}
        max={max?.slice(0, 10)}
        disabled={disabled}
        timeZone={timeZone}
        size={size}
        clearable={!required}
        aria-label={ariaLabel ? `${ariaLabel}, date` : "Date"}
        className="flex-1"
      />
      <TimePicker
        value={time.slice(0, 5)}
        onValueChange={(t) => update(date, t)}
        disabled={disabled || !date}
        size={size}
        aria-label={ariaLabel ? `${ariaLabel}, time` : "Time"}
        className="w-28 shrink-0"
      />
      <HiddenValue name={name} value={current} required={required} disabled={disabled} form={form} focusTarget={dateTrigger} missingMessage="Pick a date and time." />
    </div>
  );
}
