"use client";

import { useState } from "react";
import { DayPicker, type Matcher } from "react-day-picker";
import { addMonths, startOfMonth, todayIn } from "./dates";
import { IconChevronDown, IconChevronLeft, IconChevronRight } from "@/components/icons";
import { Tooltip } from "./tooltip";

const MONTHS = Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat("en-GB", { month: "long" }).format(new Date(2026, i, 1)).slice(0, 3));
const quietButton =
  "inline-flex h-7 items-center rounded-chip px-2 text-ui text-fg-2 outline-none hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-sage disabled:pointer-events-none disabled:opacity-40";
const navButton =
  "grid size-7 place-items-center rounded-chip text-fg-2 outline-none hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-sage disabled:pointer-events-none disabled:opacity-30";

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
          className="inline-flex h-7 items-center gap-1 rounded-chip px-2 text-ui font-medium text-fg outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-sage"
          aria-label={view === "days" ? `${title}. Choose another month` : "Back to days"}
          onClick={() => setView((v) => (v === "days" ? "months" : "days"))}
        >
          {view === "days" ? title : month.getFullYear()}
          <IconChevronDown className={`size-3.5 text-fg-3 transition-transform duration-150 ${view === "months" ? "rotate-180" : ""}`} />
        </button>
        <div className="flex items-center">
          <Tooltip content={view === "days" ? "Previous month" : "Previous year"}>
            <button
              type="button"
              className={navButton}
              aria-label={view === "days" ? "Previous month" : "Previous year"}
              disabled={view === "days" ? !canPrev : !!min && month.getFullYear() <= min.getFullYear()}
              onClick={() => setMonth((m) => addMonths(m, view === "days" ? -1 : -12))}
            >
              <IconChevronLeft />
            </button>
          </Tooltip>
          <Tooltip content={view === "days" ? "Next month" : "Next year"}>
            <button
              type="button"
              className={navButton}
              aria-label={view === "days" ? "Next month" : "Next year"}
              disabled={view === "days" ? !canNext : !!max && month.getFullYear() >= max.getFullYear()}
              onClick={() => setMonth((m) => addMonths(m, view === "days" ? 1 : 12))}
            >
              <IconChevronRight />
            </button>
          </Tooltip>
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
            weekday: "h-7 w-[34px] p-0 text-center text-caption font-medium text-fg-3",
            weeks: "",
            week: "",
            day: "p-px text-center",
            day_button:
              "relative mx-auto grid size-8 cursor-default place-items-center rounded-chip text-ui tnum text-fg outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-sage disabled:cursor-not-allowed",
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
                className={`h-9 rounded-chip text-ui outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-sage disabled:opacity-35 ${isCurrent ? "bg-lime font-medium text-lime-ink hover:bg-lime-hover" : "text-fg hover:bg-hover"} ${i === month.getMonth() && !isCurrent ? "ring-1 ring-inset ring-line-3" : ""}`}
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

export default Calendar;
