"use client";
// Find, from the bar or with ⌘K: websites as you type, and Enter asks climbOS. It searches reports, findings and visitors on the team's credit, so viewers only filter.
import { Dialog } from "@base-ui/react/dialog";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useData } from "@/lib/call";
import { day, plural } from "@/lib/format";
import { projectHref } from "@/lib/where";
import { cx, Field, Icon } from "@/ui/kit";
import { spends, useApp } from "./app";
import { SiteIcon, sortSites } from "./projects";

export const askHref = (q: string) => `/app/search?q=${encodeURIComponent(q.trim())}`;

/** Typing filters the websites at once. Enter asks climbOS, which searches reports, findings and visitors on the team's credit, so viewers only filter. */
export function SmartFind({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const router = useRouter(), asks = spends(useApp().role), q = value.trim(), ask = () => { if (asks && q.length >= 2) router.push(askHref(q)); };
  return (
    <div className="flex flex-col gap-1">
      <div className="relative">
        <Icon name="magnifying-glass" size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-fg-3" />
        <Field label={asks ? "Find a website, or ask a question" : "Find a website"} placeholder={asks ? "Find or ask" : "Find a website"} value={value} onChange={onChange} className="!border-line-2 !pl-8 !pr-8 placeholder:text-fg-2"
          onKeyDown={(e) => { if (e.key === "Escape") onChange(""); else if (e.key === "Enter") { e.preventDefault(); ask(); } }} />
        {value && <button type="button" aria-label="Clear search" onClick={() => onChange("")} className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-tiny text-fg-2 hover:bg-hover"><Icon name="xmark" size={11} /></button>}
      </div>
      {asks && q.length >= 2 && <button type="button" onClick={ask} className="flex h-8 items-center gap-2 rounded-control px-2.5 text-left text-ui text-fg-2 hover:bg-hover hover:text-fg"><Icon name="sparkles" size={13} className="text-sage" /><span className="min-w-0 flex-1 truncate">Ask about “{q}”</span><kbd className="text-caption text-fg-3">↵</kbd></button>}
    </div>
  );
}

/** The sheet. Up and Down move through the websites, Enter opens the one marked, or asks when none matches. */
export function Finder({ onClose }: { onClose: () => void }) {
  const { team, role } = useApp(), router = useRouter(), asks = spends(role), { data: sites } = useData("projects.list", { team }), [find, setFind] = useState(""), [at, setAt] = useState(0), q = find.trim().toLowerCase();
  const shown = useMemo(() => sortSites((sites ?? []).filter((s) => !s.archived && (!q || `${s.host} ${s.latest.other ?? ""} ${s.latest.headline ?? ""}`.toLowerCase().includes(q))), "latest").slice(0, 8), [sites, q]);
  useEffect(() => setAt(0), [q]);
  const rows = [...shown.map((s) => ({ key: s.host, go: projectHref(s.host) })), ...(asks && q.length >= 2 ? [{ key: "ask", go: askHref(find) }] : [])], on = rows[Math.min(at, rows.length - 1)];
  const open = (to: string) => { onClose(); router.push(to); };
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}><Dialog.Portal>
      <Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
      <Dialog.Popup aria-label="Find or ask" className="fixed left-1/2 top-[12vh] z-40 flex max-h-[70vh] w-[min(560px,calc(100vw-24px))] -translate-x-1/2 flex-col overflow-hidden rounded-panel bg-surface shadow-lg outline-none">
        <div className="relative shrink-0 border-b border-line-2">
          <Icon name="magnifying-glass" size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-fg-3" />
          <Field focus label={asks ? "Find a website, or ask a question" : "Find a website"} placeholder={asks ? "Find a website, or ask a question" : "Find a website"} value={find} onChange={setFind} height="h-14" className="!border-0 !pl-11 text-[16px] !ring-0"
            onKeyDown={(e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((n) => (rows.length ? (n + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length : 0)); } else if (e.key === "Enter" && on) { e.preventDefault(); open(on.go); } }} />
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto p-2">
          {shown.map((s) => <li key={s.host}><button type="button" aria-current={on?.key === s.host || undefined} onClick={() => open(projectHref(s.host))} className={cx("flex min-h-12 w-full items-center gap-3 rounded-control px-3 py-1.5 text-left", on?.key === s.host ? "bg-press" : "hover:bg-hover")}><SiteIcon site={s} size={28} /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{s.host}</span><span className="block truncate text-meta text-fg-2">{s.running ? "Testing now" : `Last tested ${day(s.latest.date)}`}{s.problems ? `, ${plural(s.problems, "open problem")}` : ""}</span></span></button></li>)}
          {asks && q.length >= 2 && <li><button type="button" aria-current={on?.key === "ask" || undefined} onClick={() => open(askHref(find))} className={cx("flex min-h-12 w-full items-center gap-3 rounded-control px-3 text-left", on?.key === "ask" ? "bg-press" : "hover:bg-hover")}><span className="grid size-7 shrink-0 place-items-center rounded-control bg-lime-soft text-sage"><Icon name="sparkles" size={14} /></span><span className="min-w-0 flex-1 truncate">Ask about “{find.trim()}” in every report</span></button></li>}
          {!rows.length && <li className="px-3 py-4 text-fg-2">{!sites ? "Loading your websites" : q ? "No website matches." : "Your websites will be listed here."}</li>}
        </ul>
      </Dialog.Popup>
    </Dialog.Portal></Dialog.Root>
  );
}
