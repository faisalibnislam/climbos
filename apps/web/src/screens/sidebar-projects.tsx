"use client";
// The sidebar's list of projects: the Projects row opens the whole list, with pinned sites on top of the list and the rest below. Rows can be dragged into the team's own order.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { call, refresh, useAct, useData, whileRunning } from "@/lib/call";
import { day } from "@/lib/format";
import { togetherName } from "@/lib/together";
import { cx, Field, Icon, IconButton, Menu } from "@/ui/kit";
import { spends, useApp } from "./app";
import { rowLook } from "@/lib/row-look";
import { projectActive, projectHref, useBelonging } from "@/lib/where";
import { DeleteConfirm, pageNow, type Site, SiteIcon, SORT_NAME, SORTS, sortSites, useSiteMenu, useSort } from "./project-bits";
import { called } from "@/lib/called";

function SiteLine({ s, active, onDragStart, onDrop, dragging, moves }: { s: Site; active: boolean; /** Viewers can't change the order. */ moves: boolean; onDragStart: () => void; onDrop: () => void; dragging: boolean }) {
  const [sheet, setSheet] = useState<"delete" | null>(null), [over, setOver] = useState(false), { items, error } = useSiteMenu(s, setSheet);
  const status = pageNow(s.latest)?.text ?? (s.running ? (s.latest.status === "queued" ? "Waiting to start" : `Testing · ${s.latest.done} of ${s.latest.visitors}`) : s.latest.status === "paused" ? "Paused" : `${day(s.latest.date)}${togetherName(s.latest.relation) ? ` · ${togetherName(s.latest.relation)}` : s.latest.other ? ` · vs ${s.latest.other}` : s.latest.title ? ` · ${s.latest.title}` : ""}`);
  return (
    <li draggable={moves} onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", s.host); onDragStart(); }} onDragOver={(e) => { if (dragging) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); onDrop(); }}
      className={cx("group relative rounded-control", over && "shadow-[inset_0_2px_0_var(--leaf)]")}>
      <Link href={projectHref(s.host)} draggable={false} aria-current={active ? "page" : undefined} className={cx("flex items-center gap-2.5 rounded-control py-1.5 pl-2.5 pr-8", active ? "bg-press" : "hover:bg-hover")}>
        <SiteIcon site={s} />
        <span className="min-w-0"><span className={cx("block truncate", active && "font-medium")}>{called(s)}</span><span className="flex min-w-0 items-center gap-1 text-caption font-normal text-fg-2">{s.latest.subject && <Icon name={rowLook(s.latest).icon} size={14} label={rowLook(s.latest).type ?? undefined} className="shrink-0" />}<span className="truncate">{status}</span></span></span>
      </Link>
      <span className="absolute right-1 top-1/2 -translate-y-1/2 opacity-0 focus-within:opacity-100 group-hover:opacity-100 has-[[data-popup-open]]:opacity-100"><Menu trigger={<IconButton name="ellipsis" kind="ghost" title={`More for ${called(s)}`} className="!h-6 !w-6" />} items={items} /></span>
      {error && <p className="px-2.5 pb-1 text-caption text-red">{error}</p>}
      {sheet === "delete" && <DeleteConfirm hosts={[s.host]} tests={s.tests} onClose={() => setSheet(null)} />}
    </li>
  );
}

export function ProjectList({ find }: { find: string }) {
  const { team, role } = useApp(), moves = spends(role), { error: failed, act } = useAct(), path = usePathname(), belongs = useBelonging(), router = useRouter(), { data: sites, error } = useData("projects.list", { team }, whileRunning);
  // A test that just started is in the list at once, though the list is asked for seldom while nothing runs.
  const opened = useRef(path);
  useEffect(() => { if (opened.current !== path && /^\/app\/(tests|studies|compare)\//.test(path)) refresh("projects.list"); opened.current = path; }, [path]);
  const [sort, setSort] = useSort(), [dragging, setDragging] = useState<string | null>(null);
  const q = find.trim().toLowerCase();
  const all = useMemo(() => sortSites(sites ?? [], sort), [sites, sort]);
  const shown = all.filter((s) => !s.archived && (!q || `${called(s)} ${s.latest.other ?? ""} ${s.latest.headline ?? ""}`.toLowerCase().includes(q)));
  const pinned = shown.filter((s) => s.pinned), rest = shown.filter((s) => !s.pinned);
  const active = (s: Site) => projectActive(path, s.host, belongs);
  /** Puts the dragged site before the one it was dropped on, and keeps that as the team's order. */
  const dropOn = (target: Site) => {
    const moved = dragging;
    setDragging(null);
    if (!moved || moved === target.host) return;
    const order = all.map((s) => s.host).filter((h) => h !== moved);
    order.splice(order.indexOf(target.host), 0, moved);
    setSort("custom");
    void act(async () => { await call("projects.reorder", { team, hosts: order }); refresh("projects.list"); });
  };
  const lines = (list: Site[]) => <ul>{list.map((s) => <SiteLine key={s.host} s={s} moves={moves} active={active(s)} dragging={dragging !== null && !q} onDragStart={() => setDragging(s.host)} onDrop={() => dropOn(s)} />)}</ul>;
  const here = path === "/app/projects";
  return (
    <div className="flex min-h-0 flex-1 flex-col [@media(max-height:600px)]:min-h-52 [@media(max-height:600px)]:shrink-0" onDragEnd={() => setDragging(null)}>
      <div className="group relative pb-1">
        <Link href="/app/projects" aria-current={here ? "page" : undefined} className={cx("flex h-8 items-center gap-2.5 rounded-control pl-2.5 pr-9 text-ui", here ? "bg-press font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}>
          <Icon name="globe" size={14} /><span className="flex-1">Projects</span>{sites && <span className="tabular-nums text-caption font-normal text-fg-2">{sites.filter((s) => !s.archived).length}</span>}
        </Link>
        <span className="absolute right-1 top-1"><Menu trigger={<IconButton name="sliders" kind="ghost" title="Sort projects" className="!h-6 !w-6" />} items={[...SORTS.map((s) => ({ title: SORT_NAME[s], on: s === sort, onClick: () => setSort(s) })), null, { title: "All projects", icon: "globe" as const, onClick: () => router.push("/app/projects") }]} /></span>
      </div>
      <ul className="-mx-1 relative min-h-0 flex-1 overflow-y-auto px-1">
        {pinned.length > 0 && <li className="pb-1"><div className="flex h-7 items-center px-2.5 text-caption font-medium text-fg-2">Pinned</div>{lines(pinned)}</li>}
        {rest.length > 0 && <li className="pb-1">{pinned.length > 0 && <div className="flex h-7 items-center px-2.5 text-caption font-medium text-fg-2">All</div>}{lines(rest)}</li>}
        {sites && !shown.length && <li className="px-2.5 py-1 text-meta text-fg-2">{q ? <>No project matches “{find.trim()}”.{moves && " Press Enter to ask."}</> : sites.length ? "Every project is archived." : "Your projects will be listed here."}</li>}
        {(failed ?? error?.message) && <li className="px-2.5 py-1 text-meta text-red">{failed ?? error?.message}</li>}
      </ul>
    </div>
  );
}
