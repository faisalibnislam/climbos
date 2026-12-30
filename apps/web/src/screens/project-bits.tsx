"use client";
// The small pieces of a project that the sidebar and Home show as well: its icon, its row, its menu and the order of the list. The pages themselves are in projects.tsx.
import { DESK } from "@climbos/engine/desk-parts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { letter, readInInbox, startsNow, type SubjectType } from "@climbos/engine";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day, plural, when } from "@/lib/format";
import { projectHref } from "@/lib/where";
import { fell, moveWords } from "@/lib/needs";
import { isNews } from "@climbos/cloud/same";
import { type Choice, Confirm, cx, Grade, Icon, IconButton, Menu, Select, Tag, Waiting } from "@/ui/kit";
import { blank, draft, spends, useApp } from "./app";
import { calledReport, offSite } from "./latest-report";
import { startIn } from "@/lib/home";
import { called } from "@/lib/called";
import { isNamed } from "@climbos/cloud/named";
import { useCalled } from "@/lib/use-called";
import { typeLook } from "@/lib/type-looks";
import type { IconName } from "@/ui/icons";
import { pickType } from "@/lib/pick-type";

export { kindOf, pageNow } from "@/lib/test-name";

export type Site = Answer<"projects.list">[number];
export type Test = Answer<"projects.tests">["tests"][number];

// Organising

export const SORTS = ["custom", "latest", "name", "grade", "problems"] as const;
export type Sort = (typeof SORTS)[number];
export const SORT_NAME: Record<Sort, string> = { custom: "Your order", latest: "Latest", name: "Name", grade: "Grade", problems: "Most problems" };
/** Pinned sites first, then the chosen order. */
export function sortSites(sites: Site[], sort: Sort) {
  const by: Record<Sort, (a: Site, b: Site) => number> = {
    custom: (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || b.latest.date - a.latest.date,
    latest: (a, b) => b.latest.date - a.latest.date,
    name: (a, b) => called(a).localeCompare(called(b)),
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
/** The icon of what a project is about: a globe for a website, an envelope for emails of any kind, and any other type's own. */
export function aboutIcon(host: string, about: string | null | undefined): IconName {
  if (!about) return isNamed(host) ? "folder" : "globe";
  return readInInbox(about) ? "envelope" : typeLook(about as SubjectType).icon;
}
/** The site's own icon. Without one, the icon of what is tested there, on a tint of its own. */
export function Favicon({ host, about, size = 24 }: { host: string; /** The type of its tests, when none is of a website. */ about?: string | null; size?: number }) {
  const [missing, setMissing] = useState(false), h = hue(host), radius = Math.min(12, Math.round(size * 0.25));
  // Only a website has an icon to ask for.
  if (missing || isNamed(host)) return <span aria-hidden className="grid shrink-0 place-items-center" style={{ width: size, height: size, borderRadius: radius, background: `oklch(0.78 0.07 ${h} / 0.3)`, color: `oklch(0.48 0.1 ${h})` }}><Icon name={aboutIcon(host, about)} size={Math.round(size * 0.5)} /></span>;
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
      <Favicon host={site.host} about={site.about} size={size} />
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
export function deleteText(hosts: string[], tests: number, list: (Pick<Site, "host" | "nextAt"> & { watched?: boolean })[] | undefined, /** The tools the team has besides visitor tests. What they made for a project goes with it. */ tools: readonly string[] = []) {
  const desks = DESK.filter((d) => d.ready && tools.includes(d.id)).map((d) => d.title), one = hosts.length === 1, its = one ? "Its" : "Their", these = list?.filter((s) => hosts.includes(s.host));
  const off = !these ? "Any schedules are turned off. " : these.some((s) => s.watched) ? `${its} competitor ${one ? "watch" : "watches"} and any schedules are turned off. ` : these.some((s) => s.nextAt !== null) ? `${its} schedules are turned off. ` : "";
  return `This deletes ${plural(tests, "test")} and ${tests === 1 ? "its report" : "their reports"} for the whole team, and the problems followed on ${one ? "this project" : "these projects"}, with the notes about ${one ? "it" : "them"}. ${tools.includes("critics") ? `${its} reviews by the marketing critics${tools.includes("council") ? " and the Design council" : ""} and ${one ? "its business brief" : "their business briefs"} are deleted too. ` : tools.includes("council") ? `${its} reviews by the Design council are deleted too. ` : ""}${desks.length ? `So is what ${new Intl.ListFormat("en").format(desks)} made for ${one ? "it" : "them"}. ` : ""}${off}It can’t be undone.`;
}
/** Asks before deleting every test of the sites. */
export function DeleteConfirm({ hosts, tests, onClose, onDone }: { hosts: string[]; tests: number; onClose: () => void; onDone?: () => void }) {
  const { team, me } = useApp(), { data: list } = useData("projects.list", { team }), { busy, error, act } = useAct();
  const calls = useCalled(), name = hosts.length === 1 ? calls(hosts[0]!) : plural(hosts.length, "project");
  return (
    <Confirm open title={`Delete ${name}?`} text={deleteText(hosts, tests, list, me.teams.find((t) => t.id === team)?.tools)} busy={busy && "Deleting"} error={error} onClose={onClose}
      actions={[{ title: "Delete", danger: true, stays: true, onClick: () => void act(async () => { await call("projects.remove", { team, hosts }); refresh("projects.list", "projects.tests", "runs.list", "problems.list", "schedules.list", "watches.list"); onDone?.(); onClose(); }) }]} />
  );
}
/** What can be done with one site, for its menu, and why the last thing didn't work. Viewers can only open it. */
export function useSiteMenu(site: Pick<Site, "host" | "pinned" | "archived">, open: (sheet: "delete") => void, project = true, /** Opens the website's access. Left out where there is none to show. */ access?: () => void): { items: Choice[]; error: string | null } {
  const { team, role } = useApp(), router = useRouter(), { error, act } = useAct(), change = (part: { pinned?: boolean; archived?: boolean }) => void act(async () => { await call("projects.set", { team, hosts: [site.host], ...part }); refresh("projects.list", "projects.tests"); });
  const opens: Choice[] = project ? [{ title: "Open", icon: "globe", onClick: () => router.push(projectHref(site.host)) }] : [];
  const lets: Choice[] = access ? [{ title: "Site access…", icon: "key", onClick: access }] : [];
  if (!spends(role)) return { items: [...opens, ...lets], error };
  return { error, items: [
    ...opens, ...(project ? [null] : []),
    { title: site.pinned ? "Unpin" : "Pin to top", icon: "star", onClick: () => change({ pinned: !site.pinned }) },
    { title: site.archived ? "Restore" : "Archive", icon: site.archived ? "arrow-up-from-bracket" : "circle-minus", onClick: () => change({ archived: !site.archived }) },
    ...lets,
    null,
    { title: "Delete…", danger: true, onClick: () => open("delete") },
  ] };
}
/** Starts the New test page with this address filled in. */
export function useNewTest() {
  const router = useRouter();
  // A project without an address starts with the type tested there last.
  return (host: string, last?: string | null) => { const d = { ...blank(), ...startIn(host) }; draft.now = isNamed(host) ? { ...pickType(d, last && startsNow(last) ? last : "coldEmail"), project: host } : d; router.push("/app/new"); };
}

// The Projects page

export const GRADES = ["", "A", "B", "C", "D", "F", "none"] as const;
export type GradeFilter = (typeof GRADES)[number];
export const FEW = 6;

/** The names over the figures of SiteRow. */
export const Columns = () => <><span className="flex-1">Project</span><span className="w-20">Grade</span><span className="hidden w-28 @min-[640px]/page:block">Since last test</span><span className="hidden w-32 @min-[640px]/page:block">Problems</span><span className="w-9" /></>;
export function SiteRow({ s, picked, onPick, drag }: { s: Site; picked: boolean; /** Missing for viewers, who can't change several at once. */ onPick?: (on: boolean) => void; /** Into the team's own order. Viewers can't change it. */ drag?: { on: boolean; start: () => void; end: () => void; drop: () => void } }) {
  const [sheet, setSheet] = useState<"delete" | null>(null), { items, error } = useSiteMenu(s, setSheet, true), [over, setOver] = useState(false), /* Without a grade of its own, the website shows its newest report's, and says whose it is. */ other = s.grade === null ? s.report : null, shown = s.grade ?? other?.score ?? null;
  return (
    <div draggable={Boolean(drag)} onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", s.host); drag?.start(); }} onDragEnd={() => { setOver(false); drag?.end(); }} onDragOver={(e) => { if (drag?.on) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); drag?.drop(); }}
      className={cx(over && "shadow-[inset_0_2px_0_var(--leaf)]", "group relative flex min-h-15 items-center gap-3 px-4 py-2.5 hover:bg-hover", picked && "bg-lime-soft/40")}>
      {onPick && <button type="button" role="checkbox" aria-checked={picked} aria-label={`Select ${called(s)}`} onClick={() => onPick(!picked)} className={cx("relative z-10 grid size-4 shrink-0 place-items-center rounded-tiny border", picked ? "border-leaf bg-leaf text-surface" : "border-line-3 bg-surface")}>{picked && <Icon name="check" size={10} />}</button>}
      <Favicon host={s.host} about={s.about} size={30} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2"><Link href={projectHref(s.host)} draggable={false} className="truncate font-medium after:absolute after:inset-0 hover:underline">{called(s)}</Link>{s.competitor && <Tag text="Competitor" />}{s.pinned && <Icon name="star" size={11} label="Pinned" className="text-fg-3" />}</div>
        <div className="text-pretty text-meta text-fg-2 @min-[640px]/page:truncate">{s.running ? (s.latest.status === "queued" ? "Waiting to start" : "Testing now") : `Last tested ${day(s.latest.date)}`}{` · ${plural(s.tests, "test")}`}{s.nextAt ? ` · Next ${day(s.nextAt)}` : ""}{other && ` · ${calledReport(other)}`}</div>
        {error && <div className="text-meta text-red">{error}</div>}
      </div>
      <span className="flex w-20 items-center gap-2">{shown !== null ? <><Grade letter={letter(shown)} size={26} /><span className="tabular-nums text-fg-2">{Math.round(shown)}</span></> : <span className="text-meta text-fg-2">{offSite(s) ? "No grade" : "None yet"}</span>}</span>
      <span className={cx("hidden w-28 text-meta @min-[640px]/page:block", fell(s.move) ? "text-red" : isNews(s.move) ? "text-sage" : "text-fg-2")}>{s.grade === null ? "" : moveWords(s.move)}</span>
      <span className="hidden w-32 text-meta @min-[640px]/page:block">{s.problems ? <Link href={`/app/problems?site=${encodeURIComponent(s.host)}`} className="relative z-10 text-fg-2 hover:underline">{plural(s.problems, "open problem")}</Link> : s.report ? <Link href={`/app/tests/${s.report.uuid}`} className="relative z-10 text-fg-2 hover:underline">In its report</Link> : <span className="text-fg-2">{offSite(s) ? "No report yet" : "No problems"}</span>}</span>
      <span className="relative z-10"><Menu trigger={<IconButton name="ellipsis" kind="ghost" title={`More for ${called(s)}`} />} items={items} /></span>
      {sheet === "delete" && <DeleteConfirm hosts={[s.host]} tests={s.tests} onClose={() => setSheet(null)} />}
    </div>
  );
}
