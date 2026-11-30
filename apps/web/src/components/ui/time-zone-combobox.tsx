"use client";

import { useEffect, useMemo, useState } from "react";
import { Combobox } from "./combobox";

type Zone = { value: string; label: string; region: string };

/**
 * The time zone field: a searchable Combobox ("London", "Europe", "GMT+1").
 * With no saved value it starts on the browser's own zone, set after
 * hydration so server and client render the same. Posts the IANA name.
 * (components/time-zone-picker.tsx should switch to this once its branch merges.)
 */
export function TimeZoneCombobox({
  name,
  options,
  defaultValue = "",
  disabled,
  required,
  id,
  className,
  "aria-label": ariaLabel,
}: {
  name: string;
  options: Zone[];
  defaultValue?: string;
  disabled?: boolean;
  required?: boolean;
  id?: string;
  className?: string;
  "aria-label"?: string;
}) {
  const [value, setValue] = useState(defaultValue);
  useEffect(() => {
    if (defaultValue) return;
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (options.some((o) => o.value === local)) queueMicrotask(() => setValue((v) => v || local));
  }, [defaultValue, options]);
  const items = useMemo(() => options.map((o) => ({ value: o.value, label: o.label, keywords: `${o.region} ${o.value.replace(/[/_]/g, " ")}` })), [options]);
  return (
    <Combobox
      name={name}
      options={items}
      value={value}
      onValueChange={setValue}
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
