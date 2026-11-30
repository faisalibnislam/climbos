"use client";

import { Autocomplete } from "@base-ui/react/autocomplete";
import { Popover } from "@base-ui/react/popover";
import { useMemo, useRef, useState } from "react";
import { DayPicker, type Matcher } from "react-day-picker";
import { addMonths, formatDate, parseISODate, parseTime, startOfMonth, timeSteps, toISODate, todayIn } from "./dates";
import { Calendar as CalendarGlyph, ChevronDown, ChevronLeft, ChevronRight, Clock } from "./glyphs";
import { HiddenValue } from "./hidden-value";
import { controlHeight, itemClass, layerClass, popupClass, triggerClass, triggerIconClass, type ControlSize } from "./styles";

const MONTHS = Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat("en-GB", { month: "short" }).format(new Date(2026, i, 1)));
const quietButton =
  "inline-flex h-7 items-center rounded-chip px-2 text-[13px] text-fg-2 outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-leaf/40 disabled:pointer-events-none disabled:opacity-40";
const navButton =
  "grid size-7 place-items-center rounded-chip text-fg-2 outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-leaf/40 disabled:pointer-events-none disabled:opacity-30";

/**
 * A month calendar, Monday first like the content calendar. Arrow keys move by
 * day and week, Page Up/Down by month (Shift for year), Home/End to the week's
 * ends. Click the month name to jump to another month or year.
 */
export function Calendar({
  selected,
  onSelect,
  timeZone,
  min,
  max,
  onToday,
  onClear,
  autoFocus,
}: {
  selected?: Date;
  onSelect: (d: Date) => void;
  /** Time zone used to mark today. Calendar only renders in popups (after a click), so reading the clock here is safe. */
  timeZone?: string;
  min?: Date;
  max?: Date;
  onToday?: (today: Date) => void;
  onClear?: () => void;
  autoFocus?: boolean;
}) {
  const [today] = useState(() => todayIn(timeZone));
  const [month, setMonth] = useState(() => startOfMonth(selected ?? today));
  const [view, setView] = useState<"days" | "months">("days");
  const disabled: Matcher[] = [];
  if (min) disabled.push({ before: min });
  if (max) disabled.push({ after: max });
  const canPrev = !min || startOfMonth(month) > startOfMonth(min);
  const canNext = !max || startOfMonth(month) < startOfMonth(max);
  const title = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" }).format(month);
  const todayDisabled = (min && today < min) || (max && today > max);

  return (
    <div className="w-[248px]">
      <div className="mb-2 flex items-center justify-between gap-1">
        <button
          type="button"
          className="inline-flex h-7 items-center gap-1 rounded-chip px-2 text-[13px] font-medium text-fg outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-leaf/40"
          aria-label={view === "days" ? `${title}. Choose another month` : "Back to days"}
          onClick={() => setView((v) => (v === "days" ? "months" : "days"))}
        >
          {view === "days" ? title : month.getFullYear()}
          <ChevronDown className={`size-3.5 text-fg-3 transition-transform duration-150 ${view === "months" ? "rotate-180" : ""}`} />
        </button>
        <div className="flex items-center">
          <button
            type="button"
            className={navButton}
            aria-label={view === "days" ? "Previous month" : "Previous year"}
            disabled={view === "days" ? !canPrev : !!min && month.getFullYear() <= min.getFullYear()}
            onClick={() => setMonth((m) => addMonths(m, view === "days" ? -1 : -12))}
          >
            <ChevronLeft />
          </button>
          <button
            type="button"
            className={navButton}
            aria-label={view === "days" ? "Next month" : "Next year"}
            disabled={view === "days" ? !canNext : !!max && month.getFullYear() >= max.getFullYear()}
            onClick={() => setMonth((m) => addMonths(m, view === "days" ? 1 : 12))}
          >
            <ChevronRight />
          </button>
        </div>
      </div>

      {view === "days" ? (
        <DayPicker
          mode="single"
          selected={selected}
          onSelect={(d) => {
            if (d) onSelect(d);
          }}
          month={month}
          onMonthChange={setMonth}
          weekStartsOn={1}
          showOutsideDays
          fixedWeeks
          hideNavigation
          today={today}
          disabled={disabled}
          startMonth={min}
          endMonth={max}
          autoFocus={autoFocus}
          formatters={{ formatWeekdayName: (d) => new Intl.DateTimeFormat("en-GB", { weekday: "short" }).format(d).slice(0, 2) }}
          classNames={{
            root: "",
            months: "",
            month: "",
            month_caption: "sr-only",
            caption_label: "",
            nav: "hidden",
            month_grid: "w-full border-collapse",
            weekdays: "",
            weekday: "h-7 w-[34px] p-0 text-center text-[11px] font-medium text-fg-3",
            weeks: "",
            week: "",
            day: "p-px text-center",
            day_button:
              "relative mx-auto grid size-8 cursor-default place-items-center rounded-chip text-[13px] tnum text-fg outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-leaf/50 disabled:cursor-not-allowed",
            today:
              "[&>button]:font-semibold [&>button]:after:absolute [&>button]:after:bottom-[3px] [&>button]:after:left-1/2 [&>button]:after:size-1 [&>button]:after:-translate-x-1/2 [&>button]:after:rounded-full [&>button]:after:bg-sage",
            selected: "[&>button]:bg-lime [&>button]:font-medium [&>button]:text-lime-ink [&>button]:hover:bg-lime-hover [&>button]:after:bg-lime-ink",
            outside: "[&>button]:text-fg-3",
            disabled: "[&>button]:text-fg-3 [&>button]:line-through [&>button]:decoration-fg-3/60 [&>button]:opacity-60 [&>button]:hover:bg-transparent",
            hidden: "invisible",
            focused: "",
          }}
        />
      ) : (
        <div className="grid grid-cols-3 gap-1 py-1" role="group" aria-label={`Months of ${month.getFullYear()}`}>
          {MONTHS.map((label, i) => {
            const first = new Date(month.getFullYear(), i, 1);
            const lastDay = new Date(month.getFullYear(), i + 1, 0);
            const off = (min && lastDay < min) || (max && first > max);
            const isCurrent = selected && selected.getFullYear() === month.getFullYear() && selected.getMonth() === i;
            return (
              <button
                key={label}
                type="button"
                disabled={!!off}
                onClick={() => {
                  setMonth(first);
                  setView("days");
                }}
                className={`h-9 rounded-chip text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-leaf/40 disabled:opacity-35 ${isCurrent ? "bg-lime font-medium text-lime-ink hover:bg-lime-hover" : "text-fg hover:bg-hover"} ${i === month.getMonth() && !isCurrent ? "ring-1 ring-inset ring-line-3" : ""}`}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}

      {onToday || onClear ? (
        <div className="mt-2 flex items-center justify-between border-t border-line pt-2">
          {onToday ? (
            <button type="button" className={quietButton} disabled={!!todayDisabled} onClick={() => onToday(today)}>
              Today
            </button>
          ) : (
            <span />
          )}
          {onClear ? (
            <button type="button" className={quietButton} disabled={!selected} onClick={onClear}>
              Clear
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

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
          <span className={`min-w-0 flex-1 truncate ${selected ? "tnum" : "text-fg-3"}`}>{selected ? formatDate(selected, locale) : placeholder}</span>
          <CalendarGlyph className={triggerIconClass} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner className={layerClass} sideOffset={4} align="start" collisionPadding={8}>
            <Popover.Popup className={`${popupClass} p-3`} initialFocus={false} aria-label="Choose a date">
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
          className={`group/trigger flex w-full items-center rounded-control border border-line-2 bg-surface hover:border-line-3 focus-within:border-leaf focus-within:ring-2 focus-within:ring-leaf/25 ${disabled ? "opacity-55" : ""} ${controlHeight[size]}`}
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
          <Clock className={`${triggerIconClass} mr-2.5`} />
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
      <TimePicker value={time.slice(0, 5)} onValueChange={(t) => update(date, t)} disabled={disabled || !date} size={size} aria-label={ariaLabel ? `${ariaLabel}, time` : "Time"} className="w-28 shrink-0" />
      <HiddenValue name={name} value={current} required={required} disabled={disabled} form={form} focusTarget={dateTrigger} missingMessage="Pick a date and time." />
    </div>
  );
}
