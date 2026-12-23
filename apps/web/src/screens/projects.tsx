"use client";
// A project is one website and every test of it, and the screens call it a website. This page and each project's own page organise them.
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { letter, title as wordOf } from "@climbos/engine";
import { call, refresh, useAct, useData, whileRunning, type Answer } from "@/lib/call";
import { day, plural, when } from "@/lib/format";
import { togetherName } from "@/lib/journey";
import { projectHref } from "@/lib/where";
import { bare, worstFirst } from "@/lib/website-hill";
import { rowLook } from "@/lib/test-types";
import { moved } from "@/lib/needs";
import { Button, ButtonLink, Card, type Choice, Confirm, cx, Empty, Grade, Icon, IconButton, Menu, Notice, Pad, PageHeader, Row, Scroll, Search, Select, Sheet, Tabs, Tag, Waiting, inlineLink, textLink } from "@/ui/kit";
import { MOST_AUDIENCES } from "@climbos/cloud/audiences";
import { colorOf } from "@/lib/study";
import { blank, draft, spends, useApp } from "./app";
import { AgreementCard } from "./agreement-card";
import { useSets } from "./sets";
import { Dashboard } from "./projects-dashboard";
import { PreviewSheet } from "./compare-extra";
import { ProjectPanel } from "./panel-card";
import { severity } from "./problems";
import { WebsiteHill } from "./website-hill";
import { hillButton, hillDark } from "@/ui/hill";

export type Site = Answer<"projects.list">[number];
type Test = Answer<"projects.tests">["tests"][number];

// Organising

export const SORTS = ["custom", "latest", "name", "grade", "problems"] as const;
export type Sort = (typeof SORTS)[number];
export const SORT_NAME: Record<Sort, string> = { custom: "Your order", latest: "Latest", name: "Name", grade: "Grade", problems: "Most problems" };
/** Pinned sites first, then the chosen order. */
export function sortSites(sites: Site[], sort: Sort) {
  const by: Record<Sort, (a: Site, b: Site) => number> = {
    custom: (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || b.latest.date - a.latest.date,
    latest: (a, b) => b.latest.date - a.latest.date,
    name: (a, b) => a.host.localeCompare(b.host),
    grade: (a, b) => (b.grade ?? -1) - (a.grade ?? -1) || b.latest.date - a.latest.date,
    problems: (a, b) => b.problems - a.problems || b.latest.date - a.latest.date,
  };
  return [...sites].sort((a, b) => Number(b.pinned) - Number(a.pinned) || by[sort](a, b));
}
/** A choice kept in this browser, read after the page has loaded so the server's first draw matches. */
export function usePref<T>(key: string, start: T) {
  const [value, setValue] = useState(start);
  useEffect(() => { try { const kept = localStorage.getItem(key); if (kept !== null) setValue(JSON.parse(kept) as T); } catch { /* a private window keeps nothing */ } }, [key]);
  const set = (v: T) => { setValue(v); try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* as above */ } };
  return [value, set] as const;
}
export const useSort = () => usePref<Sort>("climbos.projects.sort", "latest");
/** Where a site's row leads: its newest test, or the comparison it was part of. */
export const hrefOf = (s: Site) => (s.latest.pair ? `/app/compare/${s.latest.pair}` : `/app/tests/${s.latest.uuid}`);
export { projectHref };

// Pictures

const hue = (host: string) => [...host].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7);
/** The site's icon, or its first letter on a tint of its own when it has none. */
export function Favicon({ host, size = 24 }: { host: string; size?: number }) {
  const [missing, setMissing] = useState(false), h = hue(host), radius = Math.min(12, Math.round(size * 0.25));
  if (missing) return <span aria-hidden className="grid shrink-0 place-items-center font-semibold uppercase" style={{ width: size, height: size, borderRadius: radius, fontSize: size * 0.46, background: `oklch(0.78 0.07 ${h} / 0.3)`, color: `oklch(0.48 0.1 ${h})` }}>{host.replace(/^www\./, "").charAt(0)}</span>;
  return (
    <span aria-hidden className="grid shrink-0 place-items-center overflow-hidden border border-line-2 bg-white" style={{ width: size, height: size, borderRadius: radius }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/api/favicon/${encodeURIComponent(host)}`} alt="" width={Math.round(size * 0.66)} height={Math.round(size * 0.66)} draggable={false} onError={() => setMissing(true)} />
    </span>
  );
}
/** The icon with the latest grade in its corner, or a turning ring while a test runs. */
export function SiteIcon({ site, size = 26 }: { site: Site; size?: number }) {
  return (
    <span className="relative shrink-0" style={{ width: size, height: size }}>
      <Favicon host={site.host} size={size} />
      {site.running ? <span role="img" aria-label="A test is running" className="absolute -right-1 -bottom-1 size-3.5 animate-spin rounded-full border-2 border-leaf border-t-transparent bg-surface motion-reduce:animate-none" />
        : site.grade !== null && <Badge letter={letter(site.grade)} />}
    </span>
  );
}
const BADGE: Record<string, string> = { A: "bg-leaf text-lime-ink", B: "bg-leaf text-lime-ink", C: "bg-amber text-surface", D: "bg-amber text-surface", F: "bg-red text-surface" };
/** The grade letter in a site icon's corner, strong enough to read at this size. */
function Badge({ letter: l }: { letter: string }) {
  return <span role="img" aria-label={`Grade ${l}`} className={cx("absolute -right-1.5 -bottom-1.5 grid size-4 place-items-center rounded-[5px] text-[9.5px] font-bold leading-none ring-2 ring-shell", BADGE[l] ?? "bg-fg-3 text-surface")}>{l}</span>;
}
/** The last few grades as a line, oldest first. */
export function Trend({ scores, className, w = 64, h = 20 }: { scores: number[]; className?: string; w?: number; h?: number }) {
  if (scores.length < 2) return <span className={cx("text-fg-3", className)}>—</span>;
  const step = w / (scores.length - 1), y = (s: number) => h - 2 - (Math.max(0, Math.min(100, s)) / 100) * (h - 4);
  const up = scores.at(-1)! >= scores[0]!;
  return <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Grades: ${scores.map(Math.round).join(", ")}`} className={cx(up ? "text-leaf" : "text-amber", className)}><polyline fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" points={scores.map((s, n) => `${n * step},${y(s)}`).join(" ")} /></svg>;
}

// Changes

/** What deleting these websites does. `list` is every website of the team; until it is there, whether these have a schedule isn't known. */
export function deleteText(hosts: string[], tests: number, list: (Pick<Site, "host" | "nextAt"> & { watched?: boolean })[] | undefined) {
  const one = hosts.length === 1, its = one ? "Its" : "Their", these = list?.filter((s) => hosts.includes(s.host));
  const off = !these ? "Any schedules are turned off. " : these.some((s) => s.watched) ? `${its} competitor ${one ? "watch" : "watches"} and any schedules are turned off. ` : these.some((s) => s.nextAt !== null) ? `${its} schedules are turned off. ` : "";
  return `This deletes ${plural(tests, "test")} and ${tests === 1 ? "its report" : "their reports"} for the whole team, and the problems followed on ${one ? "this website" : "these websites"}. ${off}It can’t be undone.`;
}
/** Asks before deleting every test of the sites. */
export function DeleteConfirm({ hosts, tests, onClose, onDone }: { hosts: string[]; tests: number; onClose: () => void; onDone?: () => void }) {
  const { team } = useApp(), { data: list } = useData("projects.list", { team }), { busy, error, act } = useAct();
  const name = hosts.length === 1 ? hosts[0]! : plural(hosts.length, "website");
  return (
    <Confirm open title={`Delete ${name}?`} text={deleteText(hosts, tests, list)} busy={busy && "Deleting"} error={error} onClose={onClose}
      actions={[{ title: "Delete", danger: true, stays: true, onClick: () => void act(async () => { await call("projects.remove", { team, hosts }); refresh("projects.list", "projects.tests", "runs.list", "problems.list", "schedules.list", "watches.list"); onDone?.(); onClose(); }) }]} />
  );
}
/** What can be done with one site, for its menu, and why the last thing didn't work. Viewers can only open it. */
export function useSiteMenu(site: Pick<Site, "host" | "pinned" | "archived">, open: (sheet: "delete") => void, project = true): { items: Choice[]; error: string | null } {
  const { team, role } = useApp(), router = useRouter(), { error, act } = useAct(), change = (part: { pinned?: boolean; archived?: boolean }) => void act(async () => { await call("projects.set", { team, hosts: [site.host], ...part }); refresh("projects.list", "projects.tests"); });
  const opens: Choice[] = project ? [{ title: "Open", icon: "globe", onClick: () => router.push(projectHref(site.host)) }] : [];
  if (!spends(role)) return { items: opens, error };
  return { error, items: [
    ...opens, ...(project ? [null] : []),
    { title: site.pinned ? "Unpin" : "Pin to top", icon: "star", onClick: () => change({ pinned: !site.pinned }) },
    { title: site.archived ? "Restore" : "Archive", icon: site.archived ? "arrow-up-from-bracket" : "circle-minus", onClick: () => change({ archived: !site.archived }) },
    null,
    { title: "Delete…", danger: true, onClick: () => open("delete") },
  ] };
}
/** Starts the New test page with this address filled in. */
export function useNewTest() {
  const router = useRouter();
  return (host: string) => { draft.now = { ...blank(), address: `https://${host}` }; router.push("/app/new"); };
}

// The Websites page

const GRADES = ["", "A", "B", "C", "D", "F", "none"] as const;
type GradeFilter = (typeof GRADES)[number];
const FEW = 6;

/** The names over the figures of SiteRow. */
export const Columns = () => <><span className="flex-1">Website</span><span className="w-20">Grade</span><span className="hidden w-28 @min-[640px]/page:block">Since last test</span><span className="hidden w-32 @min-[640px]/page:block">Problems</span><span className="w-9" /></>;
export function SiteRow({ s, picked, onPick, drag }: { s: Site; picked: boolean; /** Missing for viewers, who can't change several at once. */ onPick?: (on: boolean) => void; /** Into the team's own order. Viewers can't change it. */ drag?: { on: boolean; start: () => void; end: () => void; drop: () => void } }) {
  const [sheet, setSheet] = useState<"delete" | null>(null), { items, error } = useSiteMenu(s, setSheet, true), [over, setOver] = useState(false), change = s.grade === null ? null : moved(s);
  return (
    <div draggable={Boolean(drag)} onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", s.host); drag?.start(); }} onDragEnd={() => { setOver(false); drag?.end(); }} onDragOver={(e) => { if (drag?.on) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); drag?.drop(); }}
      className={cx(over && "shadow-[inset_0_2px_0_var(--leaf)]", "group relative flex min-h-15 items-center gap-3 px-4 py-2.5 hover:bg-hover", picked && "bg-lime-soft/40")}>
      {onPick && <button type="button" role="checkbox" aria-checked={picked} aria-label={`Select ${s.host}`} onClick={() => onPick(!picked)} className={cx("relative z-10 grid size-4 shrink-0 place-items-center rounded-tiny border", picked ? "border-leaf bg-leaf text-surface" : "border-line-3 bg-surface")}>{picked && <Icon name="check" size={10} />}</button>}
      <Favicon host={s.host} size={30} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2"><Link href={projectHref(s.host)} draggable={false} className="truncate font-medium after:absolute after:inset-0 hover:underline">{s.host}</Link>{s.competitor && <Tag text="Competitor" />}{s.pinned && <Icon name="star" size={11} label="Pinned" className="text-fg-3" />}</div>
        <div className="truncate text-meta text-fg-2">{s.running ? (s.latest.status === "queued" ? "Waiting to start" : "Testing now") : `Last tested ${day(s.latest.date)}`}{` · ${plural(s.tests, "test")}`}{s.nextAt ? ` · Next ${day(s.nextAt)}` : ""}</div>
        {error && <div className="text-meta text-red">{error}</div>}
      </div>
      <span className="flex w-20 items-center gap-2">{s.grade !== null ? <><Grade letter={letter(s.grade)} size={26} /><span className="tabular-nums text-fg-2">{Math.round(s.grade)}</span></> : <span className="text-meta text-fg-2">None yet</span>}</span>
      <span className={cx("hidden w-28 text-meta @min-[640px]/page:block", (change ?? 0) < 0 ? "text-red" : (change ?? 0) > 0 ? "text-sage" : "text-fg-2")}>{s.grade === null ? "" : change === null ? "First grade" : change === 0 ? "No change" : `${change > 0 ? "Up" : "Down"} ${plural(Math.abs(change), "point")}`}</span>
      <span className="hidden w-32 text-meta @min-[640px]/page:block">{s.problems ? <Link href={`/app/problems?site=${encodeURIComponent(s.host)}`} className="relative z-10 text-fg-2 hover:underline">{plural(s.problems, "open problem")}</Link> : <span className="text-fg-2">No problems</span>}</span>
      <span className="relative z-10"><Menu trigger={<IconButton name="ellipsis" kind="ghost" title={`More for ${s.host}`} />} items={items} /></span>
      {sheet === "delete" && <DeleteConfirm hosts={[s.host]} tests={s.tests} onClose={() => setSheet(null)} />}
    </div>
  );
}

export function Projects() {
  const q = useSearchParams(), { team, role } = useApp(), { data, error } = useData("projects.list", { team }, whileRunning);
  const [sort, setSort] = useSort(), [find, setFind] = useState(""), [view, setView] = useState<"active" | "archived" | "dashboard">(() => (q.get("view") === "dashboard" ? "dashboard" : "active")), [grade, setGrade] = useState<GradeFilter>("");
  const [picked, setPicked] = useState<Set<string>>(new Set()), [sheet, setSheet] = useState<"delete" | null>(null), { busy, error: failed, act } = useAct();
  const counts = { active: (data ?? []).filter((s) => !s.archived).length, archived: (data ?? []).filter((s) => s.archived).length };
  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    return sortSites((data ?? []).filter((s) => (view === "archived") === s.archived && (!q || s.host.includes(q))
      && (!grade || (grade === "none" ? s.grade === null : s.grade !== null && letter(s.grade) === grade))), sort);
  }, [data, find, view, grade, sort]);
  // Finding, filtering and choosing several are for long lists. With a few websites they would only be in the way.
  const many = (data ?? []).length > FEW || find !== "" || grade !== "";
  const chosen = shown.filter((s) => picked.has(s.host)), hosts = chosen.map((s) => s.host);
  const pick = (host: string, on: boolean) => setPicked((p) => { const n = new Set(p); if (on) n.add(host); else n.delete(host); return n; });
  useEffect(() => setPicked(new Set()), [view, team]);
  const archive = (archived: boolean) => act(async () => { await call("projects.set", { team, hosts, archived }); setPicked(new Set()); refresh("projects.list"); });
  const all = useMemo(() => sortSites(data ?? [], sort), [data, sort]), [dragging, setDragging] = useState<string | null>(null), moves = spends(role) && !find.trim() && !grade;
  /** Puts the dragged website before the one it was dropped on, and keeps that as the team's order. */
  const dropOn = (target: string) => {
    const from = dragging; setDragging(null);
    if (!from || from === target) return;
    const order = all.map((s) => s.host).filter((h) => h !== from); order.splice(order.indexOf(target), 0, from); setSort("custom");
    void act(async () => { await call("projects.reorder", { team, hosts: order }); refresh("projects.list"); });
  };
  return (
    <>
      <PageHeader title="Websites" subtitle="Every website you test, with its latest grade" tabs={data?.length ? <Tabs tabs={[{ id: "active", title: `Active (${counts.active})` }, { id: "archived", title: `Archived (${counts.archived})` }, { id: "dashboard", title: "Dashboard" }]} value={view} onChange={setView} /> : undefined} />
      <Scroll center={!error && !!data && !data.length}>
        {error ? <Notice text={error.message} /> : !data ? <Waiting text="Loading your websites" /> : !data.length ? <Empty icon="globe" title="No websites yet" text="Each website you test is kept here, with all its tests together.">{spends(role) && <ButtonLink kind="primary" href="/app/new">Test a website</ButtonLink>}</Empty> : view === "dashboard" ? <Dashboard sites={data} /> : (
          <div className="flex flex-col gap-4">
            {many && <div className="flex flex-wrap items-center gap-2">
              <Search value={find} onChange={setFind} placeholder="Find a website" className="min-w-48 flex-1" />
              <Select label="Grade" value={grade} options={GRADES} title={(g) => (g === "" ? "Any grade" : g === "none" ? "No grade yet" : `Grade ${g}`)} onChange={setGrade} className="w-36" />
              <Select label="Sort" value={sort} options={SORTS} title={(s) => `Sort: ${SORT_NAME[s]}`} onChange={setSort} className="w-44" />
            </div>}
            {chosen.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-card border border-line-2 bg-surface-2 px-3 py-2">
                <span className="flex-1 font-medium">{plural(chosen.length, "website")} selected</span>
                <Button size="small" disabled={busy} onClick={() => void archive(view === "active")}>{view === "active" ? "Archive" : "Restore"}</Button>
                <Button size="small" disabled={busy} onClick={() => setSheet("delete")}>Delete…</Button>
                <Button size="small" kind="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
              </div>
            )}
            {failed && <Notice text={failed} />}
            {!shown.length ? <Empty icon="globe" title={view === "archived" && !counts.archived ? "Nothing archived" : "No website matches"} text={view === "archived" && !counts.archived ? "Archived websites leave Home and the sidebar and wait here until you restore them." : "Try other filters, or clear the search."} />
              : <Card>
                  <div className="flex items-center gap-3 px-4 py-2 text-meta text-fg-2">{many && spends(role) && <button type="button" role="checkbox" aria-checked={chosen.length === shown.length} aria-label="Select all" onClick={() => setPicked(chosen.length === shown.length ? new Set() : new Set(shown.map((s) => s.host)))} className={cx("grid size-4 shrink-0 place-items-center rounded-tiny border", chosen.length === shown.length ? "border-leaf bg-leaf text-surface" : "border-line-3 bg-surface")}>{chosen.length === shown.length && <Icon name="check" size={10} />}</button>}<Columns /></div>
                  {shown.map((s) => <SiteRow key={s.host} s={s} picked={picked.has(s.host)} onPick={many && spends(role) ? (on) => pick(s.host, on) : undefined} drag={moves ? { on: dragging !== null, start: () => setDragging(s.host), end: () => setDragging(null), drop: () => dropOn(s.host) } : undefined} />)}
                </Card>}
            {data.some((s) => s.more) && <p className="text-meta text-fg-2">Some older tests aren’t counted here, and a website tested only then may be missing.</p>}
          </div>
        )}
      </Scroll>
      {sheet === "delete" && <DeleteConfirm hosts={hosts} tests={chosen.reduce((n, s) => n + s.tests, 0)} onClose={() => setSheet(null)} onDone={() => setPicked(new Set())} />}
    </>
  );
}

// One website

/** What a row says a test is. Emails and search ads are compared in two or three versions on one website, so theirs names neither. */
export const kindOf = (t: Test) => (t.pair ? togetherName(t.relation) ? togetherName(t.relation)! : t.relation === "versions" && t.subject ? "Versions" : `${t.relation === "versions" ? "Two versions" : "Compared"}${t.other ? ` with ${t.other}` : ""}` : t.retest ? "Retest of a problem" : t.condition ? "Trial conditions" : t.kind === "quick" ? "Quick check" : "Full test");
const STATUS: Record<Test["status"], string> = { queued: "Waiting to start", running: "Running", paused: "Paused", finished: "", failed: "Didn’t finish", interrupted: "Stopped" };

/** How far a landing page test is once its ad test has finished: a pair is one row, and the row's own status is the ad's. Null when nothing is left to do. */
export function pageNow(t: Pick<Test, "status" | "page">): { text: string; going: boolean } | null {
  const p = t.status === "finished" ? t.page : null;
  if (!p || !["queued", "running", "paused"].includes(p.status)) return null;
  return { text: p.status === "paused" ? "Landing page paused" : p.status === "queued" && !p.done ? "Landing page waiting to start" : `Landing page: ${p.done} of ${p.visitors} done`, going: p.status !== "paused" };
}
/** A project's grade and trend come from its website tests. A page test keeps its grade on its own row in the list. */
export const websiteGrades = <T extends { score: number | null; subject?: string | null }>(tests: T[]) => tests.filter((t) => t.score !== null && !t.subject);
export function Project({ host }: { host: string }) {
  const { team } = useApp(), { data, error } = useData("projects.tests", { team, host }, 10_000), { data: list } = useData("projects.list", { team });
  const [sheet, setSheet] = useState<"delete" | "preview" | null>(null), router = useRouter(), start = useNewTest(), site = list?.find((s) => s.host === data?.host), { role } = useApp();
  const { items, error: failed } = useSiteMenu({ host: data?.host ?? host, pinned: data?.pinned ?? false, archived: data?.archived ?? false }, setSheet, false);
  const graded = websiteGrades(data?.tests ?? []);
  if (error) return <Empty fill icon="circle-exclamation" title="This website can’t be opened" text={error.message}><ButtonLink href="/app/projects">All websites</ButtonLink></Empty>;
  if (!data) return <div className="p-gutter"><Waiting text="Opening the website" /></div>;
  if (!data.tests.length) return <Empty fill icon="globe" title={`No tests of ${data.host}`} text="Its tests were deleted, or it was never tested in this team.">{spends(role) && <Button kind="primary" onClick={() => start(data.host)}>New test</Button>}</Empty>;
  const running = data.tests.find((x) => ["queued", "running"].includes(x.status));
  const tags = (data.competitor || data.archived || data.pinned) && <>{data.competitor && <Tag text="Competitor" />}{data.pinned && <Tag text="Pinned" icon="star" />}{data.archived && <Tag text="Archived" />}</>;
  const actions = <>
    {spends(role) && <button type="button" className={cx(hillButton, hillDark)} onClick={() => start(data.host)}><Icon name="plus" size={14} className="max-md:hidden" />New test</button>}
    {spends(role) && <Button className="!h-11" onClick={() => setSheet("preview")}><Icon name="code-compare" size={13} className="max-md:hidden" />Compare a preview</Button>}
    {items.length > 0 && <Menu trigger={<IconButton name="ellipsis" className="!h-11 !w-11" title={`More for ${data.host}`} />} items={items} />}
  </>;
  return (
    <>
      {sheet === "preview" && <PreviewSheet live={`https://${data.host}`} onClose={() => setSheet(null)} />}
      <div className="relative min-h-0 flex-1 overflow-y-auto">
        <WebsiteHill host={data.host} graded={graded} running={running} tags={tags} actions={actions} />
        <div className="mx-auto flex w-full max-w-[1080px] flex-col gap-8 px-gutter pb-28 pt-7">
          {failed && <Notice text={failed} />}
          {!data.competitor && <OpenProblems host={data.host} />}
          <Card title="Tests" note={site?.nextAt ? <>The next scheduled test is on {day(site.nextAt)}. <Link href="/app/schedules" className={inlineLink}>Schedules</Link></> : undefined}>
            {data.tests.map((t) => { const look = rowLook(t), page = pageNow(t); return (
              <Row key={t.uuid} title={<span className="flex min-w-0 items-center gap-2"><Icon name={look.icon} size={14} label={look.type ?? "Website"} className="shrink-0 text-fg-3" /><Link href={t.pair ? `/app/compare/${t.pair}` : `/app/tests/${t.uuid}`} className="truncate font-medium hover:underline">{look.title ?? t.headline ?? kindOf(t)}</Link></span>} note={`${when(t.date)} · ${look.type ? `${look.type}, ${kindOf(t).toLowerCase()}` : kindOf(t)}${t.audience ? ` · ${t.audience}` : ""}${STATUS[t.status] ? ` · ${t.status === "running" ? `${t.done} of ${t.visitors} done` : STATUS[t.status]}` : page ? ` · ${page.text}` : ""}`}>
                {t.score !== null && !page?.going ? <><span className="tabular-nums text-fg-2 max-sm:hidden">{Math.round(t.score)}</span><Grade letter={letter(t.score)} size={26} /></> : page?.going || ["queued", "running"].includes(t.status) ? <span role="img" aria-label="Running" className="size-4 animate-spin rounded-full border-2 border-leaf border-t-transparent motion-reduce:animate-none" /> : null}
              </Row>
            ); })}
            {data.more && <Row title={<span className="text-fg-2">There are older tests that aren’t shown.</span>} />}
          </Card>
          <Audiences host={data.host} audiences={data.audiences} />
          <ProjectPanel team={team} host={data.host} />
          <AgreementCard team={team} />
        </div>
      </div>
      {sheet === "delete" && <DeleteConfirm hosts={[data.host]} tests={data.tests.length} onClose={() => setSheet(null)} onDone={() => router.push("/app/projects")} />}
    </>
  );
}
const TOP = 3;
/** The three problems of this website to fix first, and the way to all of them. */
function OpenProblems({ host }: { host: string }) {
  const { team } = useApp(), { data } = useData("problems.list", { team }), open = data?.filter((p) => p.state === "open" && bare(p.host) === bare(host)).sort(worstFirst), all = `/app/problems?site=${encodeURIComponent(host)}`;
  return (
    <Card title={open?.length ? `${plural(open.length, "open problem")}` : "Open problems"} action={open?.length ? <Link href={all} className={cx(textLink, "text-meta font-medium")}>All problems of this website</Link> : undefined}>
      {!open ? <Pad><Waiting text="Loading problems" /></Pad> : !open.length ? <Row title="Nothing to fix right now" note="What the next full test finds is listed here, the worst first." /> : open.slice(0, TOP).map((p) => { const look = severity[p.severity as keyof typeof severity] ?? severity.low; return (
        <Row key={p.key} title={<Link href={`/app/tests/${p.run}?tab=findings#${p.finding}`} className="font-medium hover:underline">{p.title}</Link>} note={p.fix ? <span className="line-clamp-1">{p.fix}</span> : undefined}><Tag text={wordOf("severity", p.severity)} icon={look.icon} tone={look.tone} /></Row>
      ); })}
    </Card>
  );
}
type Audience = Answer<"projects.tests">["audiences"][number];
/** The groups of visitors this site is tested with. "Test all audiences" opens New test with all of them ticked. */
function Audiences({ host, audiences }: { host: string; audiences: Audience[] }) {
  const { team, role } = useApp(), router = useRouter(), { sets } = useSets(), [adding, setAdding] = useState(false), [pick, setPick] = useState(""), { busy, error, act } = useAct(), can = spends(role);
  const save = (list: { set: string; name: string }[]) => act(async () => { await call("projects.setAudiences", { team, host, audiences: list }); refresh("projects.tests"); });
  const left = sets.filter((x) => !audiences.some((a) => a.set === x.id)), full = audiences.length >= MOST_AUDIENCES;
  const add = () => { setPick(left[0]!.id); setAdding(true); };
  const testAll = () => {
    const ids = audiences.map((a) => a.set).filter((id) => sets.some((x) => x.id === id));
    draft.now = { ...blank(), address: `https://${host}`, set: ids[0] ?? blank().set, sets: ids.length > 1 ? ids : [] };
    router.push("/app/new");
  };
  return (
    <Card title="Audiences" note={audiences.length ? "Each audience is tested by its own group of visitors." : undefined}
      action={can && audiences.length ? <span className="flex gap-2">{!full && left.length > 0 && <Button icon="plus" onClick={add}>Add</Button>}{audiences.length > 1 && <Button onClick={testAll}>Test all audiences</Button>}</span> : undefined}>
      {!audiences.length && <Row title="Test the website with two groups of people or more, and compare how each one sees it.">{can && left.length > 0 && <Button icon="plus" onClick={add}>Add an audience</Button>}</Row>}
      {audiences.map((a, n) => (
        <Row key={a.set} title={<span className="flex items-center gap-2"><span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: colorOf(n) }} />{a.name}</span>} note={a.gradeAt ? `Last graded ${day(a.gradeAt)}` : "Not tested yet"}>
          <span className="flex items-center gap-3">
            {a.trend.length > 1 && <Trend scores={a.trend} />}
            {a.grade !== null ? (a.run ? <Link href={`/app/tests/${a.run}`} aria-label={`${a.name}’s latest report`}><Grade letter={letter(a.grade)} size={26} /></Link> : <Grade letter={letter(a.grade)} size={26} />) : <span className="text-fg-3">—</span>}
            {can && <IconButton name="xmark" title={`Remove ${a.name}`} disabled={busy} onClick={() => void save(audiences.filter((x) => x.set !== a.set).map(({ set, name }) => ({ set, name })))} />}
          </span>
        </Row>
      ))}
      {error && <Notice text={error} />}
      {adding && <Sheet open title="Add an audience" onClose={() => setAdding(false)} onSubmit={() => void save([...audiences.map(({ set, name }) => ({ set, name })), { set: pick, name: sets.find((x) => x.id === pick)?.name ?? "Visitors" }]).then((ok) => { if (ok) setAdding(false); })}
        footer={<><Button onClick={() => setAdding(false)}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !pick}>{busy ? "Adding…" : "Add"}</Button></>}>
        <Row title="Visitors from"><Select label="Visitors from" value={pick} options={left.map((x) => x.id)} title={(id) => sets.find((x) => x.id === id)?.name ?? ""} onChange={setPick} /></Row>
      </Sheet>}
    </Card>
  );
}
