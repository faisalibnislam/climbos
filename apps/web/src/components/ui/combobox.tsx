"use client";

import { Combobox as Base } from "@base-ui/react/combobox";
import { useMemo, useState, type ReactNode } from "react";
import { controlHeight, itemClass, layerClass, popupClass, type ControlSize } from "./styles";
import { IconCheck, IconChevronDown, IconX } from "@/components/icons";

export type ComboboxOption = {
  value: string;
  label: string;
  /** Muted text on the right of the row, e.g. an offset or a code. */
  hint?: string;
  /** Extra words that should match a search but aren't shown (region, aliases). */
  keywords?: string;
  disabled?: boolean;
};

/** Lower-cases, folds accents and collapses spaces, so "sao paulo" finds "São Paulo". */
export function normalizeSearch(s: string) {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[_\s]+/g, " ")
    .trim();
}

// Each option's searchable text, normalised once (not on every key for every row of a long list like time zones).
const hayOf = new WeakMap<ComboboxOption, string>();
function hay(o: ComboboxOption): string {
  let h = hayOf.get(o);
  if (h === undefined) {
    h = normalizeSearch(`${o.label} ${o.value} ${o.hint ?? ""} ${o.keywords ?? ""}`);
    hayOf.set(o, h);
  }
  return h;
}
// The last query's words: the list asks once per row with the same query.
let lastQuery: { raw: string; words: string[] } = { raw: "", words: [] };
function wordsOf(query: string): string[] {
  if (lastQuery.raw !== query) {
    const q = normalizeSearch(query);
    lastQuery = { raw: query, words: q ? q.split(" ") : [] };
  }
  return lastQuery.words;
}

/** True when every word of the query appears in the option's label, value, hint or keywords. */
export function matchesOption(o: ComboboxOption, query: string) {
  const words = wordsOf(query);
  if (!words.length) return true;
  const h = hay(o);
  return words.every((word) => h.includes(word));
}

export type ComboboxProps = {
  name?: string;
  options: ComboboxOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  placeholder?: string;
  emptyText?: ReactNode;
  required?: boolean;
  disabled?: boolean;
  /** Shows a small button that clears the choice. */
  clearable?: boolean;
  size?: ControlSize;
  id?: string;
  form?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  className?: string;
  /** At most this many rows in the list (long lists: the rest are found by typing). */
  limit?: number;
  /** The words typed, for lists worked out as you type (with `filter={null}`: the options are already the matches). */
  onInputValueChange?: (query: string) => void;
  /** null: show the options as given (the caller filters). */
  filter?: null;
};

/**
 * A searchable single choice for long lists (time zones, countries, states).
 * Typing filters the list by every word; arrows move, Enter picks, Escape
 * closes and restores the chosen label. The value posts through a hidden input.
 */
export function Combobox({
  name,
  options,
  value: controlled,
  defaultValue,
  onValueChange,
  placeholder = "Search…",
  emptyText = "Nothing matches.",
  required,
  disabled,
  clearable,
  size = "md",
  id,
  form,
  className = "",
  limit,
  onInputValueChange,
  filter,
  ...aria
}: ComboboxProps) {
  const byValue = useMemo(() => new Map(options.map((o) => [o.value, o])), [options]);
  const [inner, setInner] = useState<ComboboxOption | null>(() => (defaultValue ? (byValue.get(defaultValue) ?? null) : null));
  const current = controlled !== undefined ? (byValue.get(controlled) ?? null) : inner;

  return (
    <div className={`min-w-0 ${className}`} data-ui-control="">
      <Base.Root
        items={options}
        name={name}
        form={form}
        value={current}
        onValueChange={(v) => {
          const next = (v as ComboboxOption | null) ?? null;
          if (controlled === undefined) setInner(next);
          onValueChange?.(next?.value ?? "");
        }}
        itemToStringLabel={(o: ComboboxOption) => o.label}
        itemToStringValue={(o: ComboboxOption) => o.value}
        isItemEqualToValue={(a: ComboboxOption, b: ComboboxOption) => a.value === b.value}
        filter={filter === null ? null : (o: ComboboxOption, q: string) => matchesOption(o, q)}
        {...(limit ? { limit } : {})}
        {...(onInputValueChange ? { onInputValueChange: (q: string) => onInputValueChange(q) } : {})}
        required={required}
        disabled={disabled}
        autoHighlight
      >
        <Base.InputGroup
          className={`group/trigger relative flex w-full items-center rounded-control border border-line-2 bg-surface hover:border-line-3 focus-within:border-sage focus-within:ring-[3px] focus-within:ring-sage/20 data-[disabled]:opacity-55 ${controlHeight[size]}`}
        >
          <Base.Input
            id={id}
            placeholder={placeholder}
            data-ui-trigger=""
            className={`h-full min-w-0 flex-1 rounded-control bg-transparent text-fg placeholder:text-fg-3 focus:outline-none ${size === "sm" ? "pl-2.5" : "pl-3"}`}
            {...aria}
          />
          {clearable && current ? (
            <Base.Clear aria-label="Clear" className="grid size-6 shrink-0 place-items-center rounded-chip text-fg-3 hover:bg-hover hover:text-fg">
              <IconX className="size-3.5" />
            </Base.Clear>
          ) : null}
          <Base.Trigger aria-label="Show options" className="mr-1 grid size-6 shrink-0 place-items-center rounded-chip text-fg-3 hover:text-fg-2">
            <IconChevronDown className="size-4" />
          </Base.Trigger>
        </Base.InputGroup>
        <Base.Portal>
          <Base.Positioner className={layerClass} sideOffset={4} collisionPadding={8}>
            <Base.Popup className={`${popupClass} w-[var(--anchor-width)] min-w-56 max-w-[var(--available-width)]`}>
              <Base.Empty className="px-3 py-6 text-center text-ui text-fg-3 empty:hidden">{emptyText}</Base.Empty>
              <Base.List className="max-h-[min(18rem,var(--available-height))] overflow-y-auto p-1 outline-none empty:p-0">
                {(o: ComboboxOption) => (
                  <Base.Item key={o.value} value={o} disabled={o.disabled} className={`${itemClass} pr-7`}>
                    <span className="min-w-0 flex-1 truncate">{o.label}</span>
                    {o.hint ? <span className="shrink-0 text-xs text-fg-2 tnum">{o.hint}</span> : null}
                    <Base.ItemIndicator className="absolute right-2 top-1/2 flex -translate-y-1/2 text-sage">
                      <IconCheck />
                    </Base.ItemIndicator>
                  </Base.Item>
                )}
              </Base.List>
            </Base.Popup>
          </Base.Positioner>
        </Base.Portal>
      </Base.Root>
    </div>
  );
}
