"use client";

// Pick one of the workspace's companies, or none: a search-as-you-type list (findCompanies), so workspaces with
// thousands of companies never load them all. Used by the person Edit dialog and Add person.

import { useEffect, useRef, useState } from "react";
import { Combobox } from "@/components/ui";
import { findCompanies, type CompanyOption } from "@/app/person-actions";

export function CompanyPicker({
  slug,
  value,
  label,
  onChange,
  name,
  id,
  disabled,
}: {
  slug: string;
  /** The chosen company's id, or "" for none. */
  value: string;
  /** The chosen company's name, so it shows before any search. */
  label: string | null;
  onChange: (id: string, name: string | null) => void;
  name?: string;
  id?: string;
  disabled?: boolean;
}) {
  const [found, setFound] = useState<CompanyOption[]>([]);
  const [searching, setSearching] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(0);

  const search = (q: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      const n = ++latest.current;
      setSearching(true);
      const rows = await findCompanies(slug, q).catch(() => []);
      if (n === latest.current) {
        setFound(rows);
        setSearching(false);
      }
    }, 200);
  };
  useEffect(() => {
    search("");
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // Once, for the first list; later searches follow the typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const options = value && label && !found.some((o) => o.value === value) ? [{ value, label }, ...found] : found;
  return (
    <Combobox
      id={id}
      name={name}
      options={options}
      value={value}
      filter={null}
      clearable
      disabled={disabled}
      placeholder="No company"
      emptyText={searching ? "Searching…" : "No company matches. Add it on Companies first."}
      onInputValueChange={search}
      onValueChange={(v) => onChange(v, options.find((o) => o.value === v)?.label ?? null)}
      aria-label="Company"
    />
  );
}
