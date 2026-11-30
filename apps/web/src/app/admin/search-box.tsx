"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { IconSearch } from "@/components/icons";
import { Spinner } from "@/components/ui/spinner";
import { inputClass } from "@/components/ui/styles";

/**
 * Search as you type: the list updates 250ms after the last key, through
 * ?q= in the address (so it can be shared and survives a reload). Enter
 * searches straight away. Without JavaScript it is a plain GET form.
 */
export function SearchBox({ q, placeholder, label = "Search" }: { q: string; placeholder: string; label?: string }) {
  const router = useRouter();
  const path = usePathname();
  const [value, setValue] = useState(q);
  const [pending, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const go = (v: string) => {
    clearTimeout(timer.current);
    const sp = new URLSearchParams();
    if (v.trim()) sp.set("q", v.trim());
    const next = sp.size ? `${path}?${sp}` : path;
    start(() => router.replace(next, { scroll: false }));
  };

  return (
    <form
      role="search"
      action={path}
      onSubmit={(e) => {
        e.preventDefault();
        go(value);
      }}
      className="relative w-full sm:w-72"
    >
      <IconSearch aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3" />
      <input
        name="q"
        value={value}
        onChange={(e) => {
          const v = e.target.value;
          setValue(v);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => go(v), 250);
        }}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        className={`${inputClass} pl-8 pr-8`}
      />
      {pending ? (
        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-fg-3">
          <Spinner />
        </span>
      ) : null}
    </form>
  );
}
