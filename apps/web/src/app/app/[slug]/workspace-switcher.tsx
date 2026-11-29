"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { IconCheck, IconPlus } from "@/components/icons";
import { IconGrid } from "./nav-icons";

type W = { name: string; slug: string; role: string };

export function WorkspaceSwitcher({ current, workspaces }: { current: W; workspaces: W[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-hover"
      >
        <span className="grid size-6 shrink-0 place-items-center rounded-md bg-pine text-[11px] font-semibold text-lime">
          {current.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{current.name}</span>
          <span className="block text-[11px] capitalize text-fg-3">{current.role}</span>
        </span>
        <svg width="12" height="12" viewBox="0 0 12 12" className="text-fg-3" aria-hidden="true">
          <path d="m3.5 4.5 2.5-2 2.5 2M3.5 7.5l2.5 2 2.5-2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      </button>
      <div
        className={`absolute inset-x-0 top-full z-30 mt-1 origin-top rounded-lg border border-line bg-surface p-1 shadow-md ${
          open ? "visible scale-100 opacity-100" : "invisible scale-[0.98] opacity-0"
        } transition-[opacity,transform,visibility] duration-150`}
      >
        {workspaces.map((w) => (
          <Link
            key={w.slug}
            href={`/app/${w.slug}`}
            onClick={() => setOpen(false)}
            className="flex h-8 items-center gap-2 rounded-md px-2 text-[13px] hover:bg-hover"
          >
            <span className="min-w-0 flex-1 truncate">{w.name}</span>
            {w.slug === current.slug ? <IconCheck className="text-sage" /> : null}
          </Link>
        ))}
        <div className="my-1 h-px bg-line" />
        <Link
          href="/workspaces"
          onClick={() => setOpen(false)}
          className="flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-fg-2 hover:bg-hover hover:text-fg"
        >
          <IconGrid /> All workspaces
        </Link>
        <Link href="/onboarding" className="flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-fg-2 hover:bg-hover hover:text-fg">
          <IconPlus /> New workspace
        </Link>
      </div>
    </div>
  );
}
