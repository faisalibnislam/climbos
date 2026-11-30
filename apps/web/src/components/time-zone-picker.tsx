"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { TimeZoneOption } from "@/lib/business-profile";
import { COMMON_TIME_ZONES } from "@/lib/business-profile";
import { inputClass } from "@/components/ui";

/**
 * A searchable time zone picker. Type a city, country region or offset
 * ("London", "Europe", "GMT+1"). With no saved value it starts on the
 * browser's own time zone, set after hydration so server and client agree.
 */
export function TimeZonePicker({
  name,
  options,
  defaultValue = "",
  disabled = false,
  id,
  onChange,
}: {
  name: string;
  options: TimeZoneOption[];
  defaultValue?: string;
  disabled?: boolean;
  id?: string;
  /** Called when a time zone is picked from the list (not for the browser's own, filled in on load). */
  onChange?: (value: string) => void;
}) {
  const autoId = useId();
  const inputId = id ?? `${autoId}-tz`;
  const listId = `${autoId}-list`;
  const [value, setValue] = useState(defaultValue);
  const [detected, setDetected] = useState(false);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (defaultValue) return;
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (options.some((o) => o.value === local)) {
      queueMicrotask(() => {
        setValue((v) => v || local);
        setDetected(true);
      });
    }
  }, [defaultValue, options]);

  const byValue = useMemo(() => new Map(options.map((o) => [o.value, o])), [options]);
  const selected = byValue.get(value);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/\s+/g, " ");
    if (!q) return options;
    return options.filter((o) => `${o.label} ${o.value.replace(/_/g, " ")} ${o.region}`.toLowerCase().includes(q));
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const choose = (o: TimeZoneOption) => {
    setValue(o.value);
    onChange?.(o.value);
    setDetected(false);
    setQuery("");
    setOpen(false);
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, shown.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      if (open && shown[active]) {
        e.preventDefault();
        choose(shown[active]);
      }
    } else if (e.key === "Escape") {
      if (open) {
        e.preventDefault();
        setOpen(false);
        setQuery("");
      }
    }
  };

  const commonCount = query ? 0 : options.filter((o) => COMMON_TIME_ZONES.includes(o.value)).length;
  const activeId = open && shown[active] ? `${listId}-${active}` : undefined;

  return (
    <div ref={wrap} className="relative flex flex-col gap-1">
      <input type="hidden" name={name} value={value} />
      <input
        id={inputId}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        value={open ? query : (selected?.label ?? "")}
        placeholder={open ? "Search a city or region" : "Choose your time zone"}
        onFocus={() => {
          setOpen(true);
          setActive(0);
        }}
        onClick={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={onKey}
        onBlur={(e) => {
          if (!wrap.current?.contains(e.relatedTarget as Node)) {
            setOpen(false);
            setQuery("");
          }
        }}
        className={`${inputClass} pr-8`}
      />
      <span aria-hidden="true" className="pointer-events-none absolute right-3 top-2.5 text-[10px] text-fg-3">▼</span>
      {detected && !open ? <span className="text-xs text-fg-3">Detected from your browser. Change it if it&apos;s wrong.</span> : null}
      {open ? (
        <ul
          ref={list}
          id={listId}
          role="listbox"
          aria-label="Time zones"
          className="absolute top-10 z-30 max-h-64 w-full overflow-y-auto rounded-md border border-line-2 bg-surface p-1 shadow-md"
        >
          {shown.length === 0 ? <li className="px-2.5 py-2 text-[13px] text-fg-3">No time zone matches that.</li> : null}
          {shown.map((o, i) => {
            const heading = !query && (i === 0 ? (commonCount ? "Common" : o.region) : i === commonCount ? o.region : i > commonCount && shown[i - 1]!.region !== o.region ? o.region : null);
            return (
              <li key={o.value} role="presentation">
                {heading ? <p className="px-2.5 pb-1 pt-2 text-[11px] font-medium text-fg-3">{heading}</p> : null}
                <div
                  id={`${listId}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={o.value === value}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(o)}
                  onMouseEnter={() => setActive(i)}
                  className={`flex cursor-pointer items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-[13px] ${
                    i === active ? "bg-hover text-fg" : "text-fg-2"
                  } ${o.value === value ? "font-medium text-fg" : ""}`}
                >
                  <span className="truncate">{o.label}</span>
                  {query ? <span className="shrink-0 text-xs text-fg-3">{o.region}</span> : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
