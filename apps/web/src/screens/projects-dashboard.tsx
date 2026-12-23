"use client";
// The team dashboard: every site's grade, what moved, open problems and the next test, on one screen.
import Link from "next/link";
import { useMemo, useState } from "react";
import { letter, NOISE } from "@climbos/engine";
import { day, plural } from "@/lib/format";
import { cx, Grade, Icon, Select, Tip } from "@/ui/kit";
import { SiteIcon, Trend, type Site } from "./projects";

const ORDERS = ["attention", "problems", "name", "latest"] as const;
type Order = (typeof ORDERS)[number];
const ORDER_NAME: Record<Order, string> = { attention: "Lowest grade first", problems: "Most problems", name: "Name", latest: "Latest test" };
/** The last two grades of a site: how far the newest moved from the one before. */
const moveOf = (s: Site) => (s.trend.length > 1 ? Math.round(s.trend.at(-1)!) - Math.round(s.trend.at(-2)!) : null);

function Tile({ label, children, note }: { label: string; children: React.ReactNode; note?: string }) {
  return <div className="flex min-w-0 flex-col gap-1 rounded-card border border-line-2 p-4"><span className="text-meta text-fg-2">{label}</span><div className="min-w-0">{children}</div>{note && <span className="truncate text-meta text-fg-2">{note}</span>}</div>;
}
export function Move({ by }: { by: number | null }) {
  if (by === null) return <span className="text-fg-3">—</span>;
  const still = Math.abs(by) <= NOISE;
  const shown = <span className={cx("inline-flex items-center gap-1 tabular-nums", still ? "text-fg-2" : by > 0 ? "text-leaf" : "text-amber")}>{!still && <Icon name="arrow-right" size={11} className={by > 0 ? "-rotate-45" : "rotate-45"} />}{by > 0 ? `+${by}` : by}{still && by !== 0 ? <span className="sr-only"> (normal variation)</span> : null}</span>;
  return still ? <Tip text="Within normal variation">{shown}</Tip> : shown;
}

export function Dashboard({ sites }: { sites: Site[] }) {
  const [order, setOrder] = useState<Order>("attention"), live = sites.filter((s) => !s.archived);
  const graded = live.filter((s) => s.grade !== null), average = graded.length ? graded.reduce((t, s) => t + s.grade!, 0) / graded.length : null;
  const problems = live.reduce((t, s) => t + s.problems, 0), next = live.filter((s) => s.nextAt !== null).sort((a, b) => a.nextAt! - b.nextAt!)[0];
  const moved = live.filter((s) => { const m = moveOf(s); return m !== null && Math.abs(m) > NOISE; }).sort((a, b) => Math.abs(moveOf(b)!) - Math.abs(moveOf(a)!));
  const rows = useMemo(() => [...live].sort((a, b) => order === "name" ? a.host.localeCompare(b.host) : order === "problems" ? b.problems - a.problems || a.host.localeCompare(b.host)
    : order === "latest" ? b.latest.date - a.latest.date : (a.grade ?? 101) - (b.grade ?? 101) || b.problems - a.problems), [live, order]);
  if (!live.length) return <p className="text-fg-2">Every active website shows here with its grade, open problems and next test.</p>;
  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Websites" note={`${graded.length} with a grade`}><span className="text-figure tabular-nums">{live.length}</span></Tile>
        <Tile label="Average grade" note="Of each site’s newest grade">{average === null ? <span className="text-fg-3">—</span> : <span className="flex items-center gap-2.5"><Grade letter={letter(average)} size={28} /><span className="text-figure tabular-nums">{Math.round(average)}</span></span>}</Tile>
        <Tile label="Open problems" note={problems ? `Across ${plural(live.filter((s) => s.problems).length, "website")}` : "Nothing open"}><Link href="/app/problems" className="text-figure tabular-nums hover:underline">{problems}</Link></Tile>
        <Tile label="Next test" note={next ? next.host : "Nothing scheduled"}>{next ? <span className="text-figure">{day(next.nextAt!)}</span> : <Link href="/app/schedules" className="text-fg-2 underline underline-offset-2">Schedule one</Link>}</Tile>
      </div>
      {moved.length > 0 && <section className="flex flex-col gap-2">
        <h2 className="text-section-title">Grades that moved</h2>
        <p className="text-meta text-fg-2">The newest test against the one before, when it moved more than {NOISE} points.</p>
        <ul className="flex flex-wrap gap-2">{moved.slice(0, 8).map((s) => <li key={s.host}><Link href={`/app/tests/${s.latest.uuid}`} className="flex items-center gap-2 rounded-control border border-line-2 px-3 py-1.5 hover:bg-surface-2"><SiteIcon site={s} size={18} /><span className="max-w-48 truncate">{s.host}</span><Move by={moveOf(s)} /></Link></li>)}</ul>
      </section>}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-section-title">Every website</h2><Select label="Order" value={order} options={ORDERS} title={(o) => ORDER_NAME[o]} onChange={setOrder} className="w-48" /></div>
        <div className="overflow-x-auto rounded-card border border-line-2">
          <table className="w-full min-w-[860px] border-collapse text-left">
            <thead><tr className="text-meta text-fg-2 [&>th]:px-4 [&>th]:py-2.5 [&>th]:font-medium [&>th]:whitespace-nowrap"><th>Website</th><th>Grade</th><th>Change</th><th>Trend</th><th className="text-right">Open problems</th><th>Last test</th><th>Next test</th></tr></thead>
            <tbody>{rows.map((s) => <tr key={s.host} className="border-t border-line [&>td]:whitespace-nowrap [&>td]:px-4 [&>td]:py-2.5">
              <td><Link href={`/app/projects/${encodeURIComponent(s.host)}`} className="flex min-w-0 items-center gap-2.5 hover:underline"><SiteIcon site={s} size={22} /><span className="truncate">{s.host}</span>{s.running && <span className="text-meta text-fg-2">testing now</span>}</Link></td>
              <td>{s.grade === null ? <span className="text-fg-2">No grade</span> : <span className="flex items-center gap-2 tabular-nums"><Grade letter={letter(s.grade)} size={22} />{Math.round(s.grade)}</span>}</td>
              <td><Move by={moveOf(s)} /></td>
              <td><Trend scores={s.trend} /></td>
              <td className="text-right tabular-nums">{s.problems ? <Link href={`/app/problems?site=${encodeURIComponent(s.host)}`} className="hover:underline">{s.problems}</Link> : <span className="text-fg-2">0</span>}</td>
              <td className="text-fg-2">{day(s.latest.date)}</td>
              <td className={s.nextAt ? undefined : "text-fg-2"}>{s.nextAt ? day(s.nextAt) : "Not scheduled"}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
