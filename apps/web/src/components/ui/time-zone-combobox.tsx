"use client";

import { useEffect, useMemo, useState } from "react";
import { Combobox } from "./combobox";

type Zone = { value: string; label: string; region: string; offset?: string };

/**
 * The time zone field: a searchable Combobox ("London", "Europe", "GMT+1").
 * With no saved value it starts on the browser's own zone, set after
 * hydration so server and client render the same. Posts the IANA name.
 * `onValueChange` runs when someone picks a zone (not for the browser's own, filled in on load, and not when the
 * box is emptied to search again).
 */
export function TimeZoneCombobox({
  name,
  options,
  defaultValue = "",
  disabled,
  required,
  id,
  className,
  onValueChange,
  "aria-label": ariaLabel,
}: {
  name: string;
  options: Zone[];
  defaultValue?: string;
  disabled?: boolean;
  required?: boolean;
  id?: string;
  className?: string;
  onValueChange?: (value: string) => void;
  "aria-label"?: string;
}) {
  const [value, setValue] = useState(defaultValue);
  useEffect(() => {
    if (defaultValue) return;
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (options.some((o) => o.value === local)) queueMicrotask(() => setValue((v) => v || local));
  }, [defaultValue, options]);
  const items = useMemo(() => options.map((o) => ({ value: o.value, label: o.label, keywords: `${o.region} ${o.value.replace(/[/_]/g, " ")} ${o.offset ?? ""}` })), [options]);
  return (
    <Combobox
      name={name}
      options={items}
      value={value}
      onValueChange={(v) => {
        // Emptying the box to type another place isn't a choice: the zone stays until one is picked (an autosaving
        // field would otherwise save "no zone" on the first key).
        if (!v && value) return;
        setValue(v);
        onValueChange?.(v);
      }}
      placeholder="Search a city or region"
      emptyText="No time zone matches. Try a city or a country region."
      disabled={disabled}
      required={required}
      id={id}
      className={className}
      aria-label={ariaLabel}
    />
  );
}
