"use client";
// The sidebar's search and its list of projects: pinned ones on top, folders that fold, the rest below. Rows can be dragged into the team's own order.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { call, refresh, useData } from "@/lib/call";
import { day } from "@/lib/format";
import { cx, Field, Icon, IconButton, Menu } from "@/ui/kit";
import { useApp } from "./app";
import { DeleteConfirm, hrefOf, MoveSheet, projectHref, type Site, SiteIcon, SORT_NAME, SORTS, sortSites, usePref, useSiteMenu, useSort } from "./projects";

export const askHref = (q: string) => `/app/search?q=${encodeURIComponent(q.trim())}`;

/** Typing filters the projects at once. Enter asks climbOS, which searches reports, findings and visitors. */
export function SmartFind({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const router = useRouter(), q = value.trim(), ask = () => { if (q.length >= 2) router.push(askHref(q)); };
  return (
    <div className="flex flex-col gap-1">
      <div className="relative">
        <Icon name="magnifying-glass" size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-fg-3" />
        <Field label="Find a project, or ask a question" placeholder="Find or ask" value={value} onChange={onChange} className="!border-line-2 !pl-8 !pr-8 placeholder:text-fg-2"
          onKeyDown={(e) => { if (e.key === "Escape") onChange(""); else if (e.key === "Enter") { e.preventDefault(); ask(); } }} />
        {value && <button type="button" aria-label="Clear search" onClick={() => onChange("")} className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-tiny text-fg-2 hover:bg-hover"><Icon name="xmark" size={11} /></button>}
      </div>
      {q.length >= 2 && <button type="button" onClick={ask} className="flex h-8 items-center gap-2 rounded-control px-2.5 text-left text-ui text-fg-2 hover:bg-hover hover:text-fg"><Icon name="sparkles" size={13} className="text-sage" /><span className="min-w-0 flex-1 truncate">Ask about “{q}”</span><kbd className="text-caption text-fg-3">↵</kbd></button>}
    </div>
  );
}

function SiteLine({ s, active, onDragStart, onDrop, dragging }: { s: Site; active: boolean; onDragStart: () => void; onDrop: () => void; dragging: boolean }) {
  const [sheet, setSheet] = useState<"move" | "delete" | null>(null), [over, setOver] = useState(false), items = useSiteMenu(s, setSheet);
  const status = s.running ? (s.latest.status === "queued" ? "Waiting to start" : `Testing · ${s.latest.done} of ${s.latest.visitors}`) : s.latest.status === "paused" ? "Paused" : `${day(s.latest.date)}${s.latest.other ? ` · vs ${s.latest.other}` : ""}`;
  return (
    <li draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", s.host); onDragStart(); }} onDragOver={(e) => { if (dragging) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); onDrop(); }}
      className={cx("group relative rounded-control", over && "shadow-[inset_0_2px_0_var(--leaf)]")}>
      <Link href={hrefOf(s)} draggable={false} aria-current={active ? "page" : undefined} className={cx("flex items-center gap-2.5 rounded-control py-1.5 pl-2.5 pr-8", active ? "bg-press" : "hover:bg-hover")}>
        <SiteIcon site={s} />
        <span className="min-w-0"><span className={cx("block truncate", active && "font-medium")}>{s.host}</span><span className="block truncate text-caption font-normal text-fg-2">{status}</span></span>
      </Link>
      <span className="absolute right-1 top-1/2 -translate-y-1/2 opacity-0 focus-within:opacity-100 group-hover:opacity-100 has-[[data-popup-open]]:opacity-100"><Menu trigger={<IconButton name="ellipsis" kind="ghost" title={`More for ${s.host}`} className="!h-6 !w-6" />} items={items} /></span>
      {sheet === "move" && <MoveSheet hosts={[s.host]} current={s.folder} onClose={() => setSheet(null)} />}
      {sheet === "delete" && <DeleteConfirm hosts={[s.host]} tests={s.tests} onClose={() => setSheet(null)} />}
    </li>
  );
}

export function ProjectList({ find }: { find: string }) {
  const { team } = useApp(), path = usePathname(), router = useRouter(), { data: sites, error } = useData("projects.list", { team }, 6000), { data: folders } = useData("folders.list", { team });
  const [sort, setSort] = useSort(), [folded, setFolded] = usePref<string[]>("climbos.projects.folded", []), [dragging, setDragging] = useState<string | null>(null), [overFolder, setOverFolder] = useState<string | null>(null);
  const q = find.trim().toLowerCase();
  const all = useMemo(() => sortSites(sites ?? [], sort), [sites, sort]);
  const shown = all.filter((s) => !s.archived && (!q || `${s.host} ${s.latest.other ?? ""} ${s.latest.headline ?? ""}`.toLowerCase().includes(q)));
  const named = (folders ?? []).filter((f) => shown.some((s) => !s.pinned && s.folder === f.id));
  const groups: { id: string | null; title: string | null; sites: Site[] }[] = [
    { id: "pinned", title: shown.some((s) => s.pinned) ? "Pinned" : null, sites: shown.filter((s) => s.pinned) },
    ...named.map((f) => ({ id: f.id, title: f.name, sites: shown.filter((s) => !s.pinned && s.folder === f.id) })),
    { id: null, title: named.length && shown.some((s) => !s.pinned && !named.some((f) => f.id === s.folder)) ? "Other" : null, sites: shown.filter((s) => !s.pinned && !named.some((f) => f.id === s.folder)) },
  ];
  const active = (s: Site) => path === hrefOf(s) || path === projectHref(s.host) || (s.latest.pair !== null && path === `/app/tests/${s.latest.uuid}`);
  /** Puts the dragged site before the one it was dropped on, and keeps that as the team's order. */
  const dropOn = (target: Site) => {
    const moved = dragging;
    setDragging(null);
    if (!moved || moved === target.host) return;
    const order = all.map((s) => s.host).filter((h) => h !== moved);
    order.splice(order.indexOf(target.host), 0, moved);
    setSort("custom");
    void call("projects.reorder", { team, hosts: order }).then(() => refresh("projects.list"));
  };
  const dropIn = (folder: string) => { const moved = dragging; setDragging(null); setOverFolder(null); if (moved) void call("projects.set", { team, hosts: [moved], folder }).then(() => refresh("projects.list", "runs.list")); };
  const fold = (id: string) => setFolded(folded.includes(id) ? folded.filter((f) => f !== id) : [...folded, id]);
  return (
    <div className="flex min-h-0 flex-1 flex-col" onDragEnd={() => { setDragging(null); setOverFolder(null); }}>
      <div className="flex items-center justify-between gap-2 pb-1.5 pl-2.5">
        <Link href="/app/projects" className="text-meta font-medium text-fg-2 hover:text-fg">Projects</Link>
        <Menu trigger={<IconButton name="sliders" kind="ghost" title="Sort projects" className="!h-6 !w-6" />} items={[...SORTS.map((s) => ({ title: SORT_NAME[s], on: s === sort, onClick: () => setSort(s) })), null, { title: "All projects", icon: "globe" as const, onClick: () => router.push("/app/projects") }]} />
      </div>
      <ul className="-mx-1 relative min-h-0 flex-1 overflow-y-auto px-1">
        {groups.map((g) => g.sites.length > 0 && (
          <li key={g.id ?? "rest"} className="pb-1">
            {g.title && (g.id && g.id !== "pinned"
              ? <button type="button" aria-expanded={!folded.includes(g.id)} onClick={() => fold(g.id!)} onDragOver={(e) => { if (dragging) { e.preventDefault(); setOverFolder(g.id); } }} onDragLeave={() => setOverFolder(null)} onDrop={(e) => { e.preventDefault(); dropIn(g.id!); }}
                  className={cx("flex h-7 w-full items-center gap-1.5 rounded-control px-2.5 text-left text-caption font-medium text-fg-2 hover:bg-hover hover:text-fg", overFolder === g.id && "bg-lime-soft text-sage")}>
                  <Icon name={folded.includes(g.id) ? "chevron-right" : "chevron-down"} size={9} className="text-fg-3" /><Icon name="folder" size={11} /><span className="min-w-0 flex-1 truncate">{g.title}</span><span className="tabular-nums text-fg-3">{g.sites.length}</span>
                </button>
              : <div className="flex h-7 items-center px-2.5 text-caption font-medium text-fg-3">{g.title}</div>)}
            {!(g.id && g.id !== "pinned" && folded.includes(g.id)) && <ul>{g.sites.map((s) => <SiteLine key={s.host} s={s} active={active(s)} dragging={dragging !== null && !q} onDragStart={() => setDragging(s.host)} onDrop={() => dropOn(s)} />)}</ul>}
          </li>
        ))}
        {sites && !shown.length && <li className="px-2.5 py-1 text-meta text-fg-2">{q ? <>No project matches “{find.trim()}”. Press Enter to ask.</> : sites.length ? "Every project is archived." : "Your projects will be listed here."}</li>}
        {error && <li className="px-2.5 py-1 text-meta text-red">{error.message}</li>}
      </ul>
    </div>
  );
}
