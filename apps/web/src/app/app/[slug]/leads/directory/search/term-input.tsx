"use client";

// A typeahead that picks several values as chips (job titles, industries,
// countries…). Suggestions show their result counts when the search has them;
// anything typed can be added too, unless `freeText` is off.

import { useId, useState, type KeyboardEvent } from "react";
import { normalizeSearch } from "@/components/ui";
import { inputClass } from "@/components/ui/styles";
import { formatCompact } from "@/lib/directory-search";
import { ValueChip } from "./parts";

export type Suggestion = { value: string; label: string; count?: number };

export function TermInput({
  label,
  values,
  onChange,
  suggestions = [],
  placeholder = "Type to search",
  tone = "include",
  freeText = true,
  labelOf = (v) => v,
}: {
  /** Names the input and its chips ("Job titles to include"). */
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  suggestions?: Suggestion[];
  placeholder?: string;
  tone?: "include" | "exclude";
  freeText?: boolean;
  labelOf?: (value: string) => string;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const chosen = new Set(values.map((v) => v.toLowerCase()));
  const q = normalizeSearch(text);
  const matching = suggestions
    .filter((s) => !chosen.has(s.value.toLowerCase()))
    .filter((s) => !q || normalizeSearch(`${s.label} ${s.value}`).includes(q))
    .slice(0, 8);
  const typed = text.trim();
  const exact = matching.some((s) => s.value.toLowerCase() === typed.toLowerCase() || s.label.toLowerCase() === typed.toLowerCase());
  const rows: Suggestion[] = [...(freeText && typed && !exact && !chosen.has(typed.toLowerCase()) ? [{ value: typed, label: `Add "${typed}"` }] : []), ...matching];
  const showList = open && rows.length > 0;
  const at = Math.min(active, rows.length - 1);

  const add = (v: string) => {
    const value = v.trim();
    if (!value || chosen.has(value.toLowerCase())) return;
    onChange([...values, value]);
    setText("");
    setActive(0);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, rows.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const row = showList ? rows[at] : null;
      if (row) add(row.value);
      else if (freeText && typed) add(typed);
    } else if (e.key === "Escape") {
      if (showList) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    } else if (e.key === "Backspace" && !text && values.length) {
      onChange(values.slice(0, -1));
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      {values.length ? (
        <div className="flex flex-wrap gap-1" aria-label={label} role="list">
          {values.map((v) => (
            <span role="listitem" key={v} className="max-w-full">
              <ValueChip tone={tone} removeLabel={`Remove ${labelOf(v)}`} onRemove={() => onChange(values.filter((x) => x !== v))}>
                {labelOf(v)}
              </ValueChip>
            </span>
          ))}
        </div>
      ) : null}
      <div className="relative">
        <input
          role="combobox"
          aria-label={label}
          aria-expanded={showList}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={showList ? `${id}-opt-${at}` : undefined}
          value={text}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          className={`${inputClass} h-7`}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
        {showList ? (
          <ul
            id={`${id}-list`}
            role="listbox"
            aria-label={`${label} suggestions`}
            className="absolute inset-x-0 top-full z-20 mt-1 max-h-60 overflow-y-auto rounded-control border border-line bg-surface p-1 shadow-md"
          >
            {rows.map((s, i) => (
              <li
                key={`${s.value}-${i}`}
                id={`${id}-opt-${i}`}
                role="option"
                aria-selected={i === at}
                // Keep focus in the input: pick on mouse down, before blur closes the list.
                onMouseDown={(e) => {
                  e.preventDefault();
                  add(s.value);
                }}
                onMouseEnter={() => setActive(i)}
                className={`flex min-h-8 cursor-default items-center gap-2 rounded-chip px-2 py-1 text-ui ${i === at ? "bg-hover" : ""}`}
              >
                <span className="min-w-0 flex-1 truncate">{s.label}</span>
                {typeof s.count === "number" ? <span className="tnum shrink-0 text-meta text-fg-2">{formatCompact(s.count)}</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
