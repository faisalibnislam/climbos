"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { IconCheck, IconPlus } from "@/components/icons";
import { IconGrid } from "./nav-icons";
import { useSidebar } from "./sidebar-frame";
import { SideTip } from "./sidebar-tooltip";

type W = { name: string; slug: string; role: string; logo?: string | null };

/** A workspace's logo fitted in a square on a neutral tile (never stretched or cropped), else its initial. */
export function WorkspaceTile({ name, logo, size = 24 }: { name: string; logo?: string | null; size?: number }) {
  if (logo) {
    return (
      <span className="grid shrink-0 place-items-center overflow-hidden rounded-[6px] border border-line bg-white p-0.5" style={{ width: size, height: size }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={logo} alt="" width={size} height={size} decoding="async" className="size-full object-contain" />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center rounded-[6px] bg-pine font-semibold text-lime"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.45) }}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function WorkspaceSwitcher({ current, workspaces }: { current: W; workspaces: W[] }) {
  const { compact } = useSidebar();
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
      <SideTip enabled={compact && !open} label={current.name}>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-label={compact ? `Workspace: ${current.name}` : undefined}
          className={`flex items-center gap-2 rounded-[8px] text-left hover:bg-hover ${compact ? "size-9 justify-center" : "w-full px-1.5 py-1.5"}`}
        >
          <WorkspaceTile name={current.name} logo={current.logo} size={compact ? 28 : 24} />
          {compact ? null : (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{current.name}</span>
                <span className="block text-[11px] capitalize text-fg-3">{current.role}</span>
              </span>
              <svg width="12" height="12" viewBox="0 0 12 12" className="text-fg-3" aria-hidden="true">
                <path d="m3.5 4.5 2.5-2 2.5 2M3.5 7.5l2.5 2 2.5-2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              </svg>
            </>
          )}
        </button>
      </SideTip>
      <div
        className={`absolute z-30 origin-top rounded-[8px] border border-line bg-surface p-1 shadow-md ${compact ? "left-full top-0 ml-2 w-60" : "inset-x-0 top-full mt-1"} ${
          open ? "visible scale-100 opacity-100" : "invisible scale-[0.98] opacity-0"
        } transition-[opacity,transform,visibility] duration-150`}
      >
        {workspaces.map((w) => (
          <Link
            key={w.slug}
            href={`/app/${w.slug}`}
            onClick={() => setOpen(false)}
            className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-[13px] hover:bg-hover"
          >
            <WorkspaceTile name={w.name} logo={w.logo} size={20} />
            <span className="min-w-0 flex-1 truncate">{w.name}</span>
            {w.slug === current.slug ? <IconCheck className="text-sage" /> : null}
          </Link>
        ))}
        <div className="my-1 h-px bg-line" />
        <Link
          href="/workspaces"
          onClick={() => setOpen(false)}
          className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-[13px] text-fg-2 hover:bg-hover hover:text-fg"
        >
          <IconGrid /> All workspaces
        </Link>
        <Link href="/onboarding" className="flex h-8 items-center gap-2 rounded-[6px] px-2 text-[13px] text-fg-2 hover:bg-hover hover:text-fg">
          <IconPlus /> New workspace
        </Link>
      </div>
    </div>
  );
}
