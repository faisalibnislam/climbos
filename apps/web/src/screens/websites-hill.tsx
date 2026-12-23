"use client";
// The opening of the Websites page: up to five websites on the hill, the better the grade the higher. The list under it has all of them.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { letter } from "@climbos/engine";
import { plural, when } from "@/lib/format";
import { projectHref } from "@/lib/where";
import { cx, Field, Icon } from "@/ui/kit";
import { hillButton, hillDark, HillScene, HillText, HillTitle, rising, Stand } from "@/ui/hill";
import { blank, draft, spends, useApp } from "./app";
import { Favicon, hrefOf, type Site } from "./projects";

const MOST = 5;
/** Points a website's grade moved since the test before, or null when there are fewer than two. */
export const moved = (s: Pick<Site, "trend">): number | null => (s.trend.length > 1 ? Math.round(s.trend.at(-1)!) - Math.round(s.trend.at(-2)!) : null);
/** Who stands on the hill: pinned websites first, then those tested last. The lowest grade stands lowest, and one without a grade yet starts at the bottom. */
export function onHill(sites: Site[]): Site[] {
  return sites.filter((s) => !s.archived && !s.competitor).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.latest.date - a.latest.date).slice(0, MOST).sort((a, b) => (a.grade ?? -1) - (b.grade ?? -1));
}
const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
const count = (n: number) => NUMBERS[n] ?? String(n);
/** Its newest test was asked for and hasn't begun. */
const waits = (s: Site) => s.latest.status === "queued";
/** After this long, a test that hasn't begun is worth a look. */
const LONG = 15 * 60_000;
type News = { title: string; text: string; next: { host: string; label: string; href: string } | null };
/** What the hill says, and the one thing to open next: first what is running, then what waits, what slipped, and what is open. */
export function hillNews(all: Site[], now = Date.now()): News {
  const sites = all.filter((s) => !s.archived && !s.competitor), running = sites.filter((s) => s.running && !waits(s)), waiting = sites.filter((s) => s.running && waits(s)).sort((a, b) => a.latest.date - b.latest.date), down = sites.filter((s) => (moved(s) ?? 0) < 0).sort((a, b) => moved(a)! - moved(b)!), open = sites.filter((s) => s.problems > 0).sort((a, b) => b.problems - a.problems);
  const higher = "The higher a website stands, the better its grade.", site = (s: Site, label: string) => ({ host: s.host, label, href: projectHref(s.host) }), test = (s: Site, label: string) => ({ host: s.host, label, href: hrefOf(s) });
  if (running.length) return { title: running.length === 1 ? `People are on ${running[0]!.host} now` : `${count(running.length)} tests are running`, text: higher, next: test(running[0]!, "Watch") };
  if (waiting.length) { const s = waiting[0]!, late = now - s.latest.date > LONG; return { title: late ? `A test of ${s.host} hasn’t started` : `A test of ${s.host} is about to start`, text: late ? `It has been waiting since ${when(s.latest.date)}.` : higher, next: test(s, late ? "See why" : "Open the test") }; }
  if (down.length) return { title: down.length === 1 ? `${down[0]!.host} slipped ${plural(-moved(down[0]!)!, "point")}` : `${count(down.length)} websites slipped since their last test`, text: down.length === 1 ? higher : `${higher} ${down[0]!.host} fell the most.`, next: site(down[0]!, `See ${down[0]!.host}`) };
  if (open.length) { const n = open.reduce((x, s) => x + s.problems, 0); return { title: `${n < 10 ? count(n) : n} ${n === 1 ? "problem" : "problems"} to fix`, text: open.length === 1 ? higher : `${higher} ${open[0]!.host} has the most to fix.`, next: site(open[0]!, `Start with ${open[0]!.host}`) }; }
  return { title: "Everything is holding up", text: higher, next: null };
}

const TONE: Record<string, string> = { A: "#5c8f2c", B: "#5c8f2c", C: "#b3560f", D: "#b3560f", F: "#c8385a" };
function Dial({ grade }: { grade: number }) {
  const l = letter(grade), c = TONE[l] ?? "#8d8f88";
  return <span role="img" aria-label={`Grade ${l}, ${Math.round(grade)} of 100`} className="grid size-11 shrink-0 place-items-center rounded-full" style={{ background: `conic-gradient(${c} ${grade}%, #e6e9e0 0)` }}><span className="grid size-[34px] place-items-center rounded-full bg-white text-[16px] font-semibold" style={{ color: c }}>{l}</span></span>;
}
function Flag({ s }: { s: Site }) {
  const change = moved(s), says = s.running ? (waits(s) ? "Waiting to start" : "Testing now") : change === null ? "Tested once" : change === 0 ? "No change" : `${change > 0 ? "Up" : "Down"} ${plural(Math.abs(change), "point")}`;
  return (
    <Link href={projectHref(s.host)} className="block rounded-panel bg-white p-3.5 text-[#171f13] shadow-[0_10px_28px_rgb(23_31_19/0.18)] hover:-translate-y-0.5 @max-[768px]/page:rounded-control @max-[768px]/page:p-1.5">
      <span className="flex flex-col items-center gap-0.5 @min-[768px]/page:hidden"><Favicon host={s.host} size={26} />{s.grade !== null && <span className="text-meta font-semibold leading-none" style={{ color: TONE[letter(s.grade)] }}>{letter(s.grade)}</span>}</span>
      {/* The name has a line of its own, so it is cut only when it has to be. */}
      <span className="block truncate text-[15px] font-semibold @max-[768px]/page:sr-only">{s.host.replace(/^www\./, "")}</span>
      <span className="mt-1.5 flex items-center justify-between gap-2 @max-[768px]/page:sr-only">
        <span className="min-w-0 text-meta"><span className={cx("block truncate", !s.running && (change ?? 0) < 0 ? "text-[#a12f4b]" : "text-[#5a6054]")}>{says}</span><span className="block truncate text-[#5a6054]">{s.problems ? plural(s.problems, "open problem") : "No open problems"}</span></span>
        {s.grade !== null ? <><span className="@max-[1024px]/page:hidden"><Dial grade={s.grade} /></span><span aria-hidden className="text-title @min-[1024px]/page:hidden" style={{ color: TONE[letter(s.grade)] }}>{letter(s.grade)}</span></> : <span aria-hidden className="h-11 @max-[1024px]/page:hidden" />}
      </span>
    </Link>
  );
}

export function WebsitesHill({ sites }: { sites: Site[] }) {
  const some = onHill(sites), tops = rising(Math.max(3, some.length), 0.88, 0.52), news = hillNews(sites);
  return (
    <HillScene label="Your websites on the hill" tall tops={tops} words={<><HillTitle>{news.title}</HillTitle><HillText>{news.text}</HillText>{news.next && <Link href={news.next.href} className={cx(hillButton, hillDark, "mt-4 max-w-full")}><span className="truncate">{news.next.label}</span></Link>}</>}>
      {some.map((s, n) => <Stand key={s.host} tops={tops} n={n} wide><Flag s={s} /></Stand>)}
    </HillScene>
  );
}

/** Before the first test: the hill, and the one thing a test needs. */
export function FirstHill() {
  const { role } = useApp(), router = useRouter(), [address, setAddress] = useState(""), can = spends(role), tops = rising(4, 0.86, 0.5);
  const next = () => { draft.now = { ...blank(), address: address.trim() }; router.push("/app/new"); };
  return (
    <HillScene label="Start here" tall tops={tops} words={<>
      <HillTitle>{can ? "Which website should people visit first?" : "No tests yet"}</HillTitle>
      <HillText>{can ? "Simulated visitors look around, say what they think, and stop where it gets hard. You see where, why, and what to fix." : "When someone in your team tests a website, it stands here with its grade."}</HillText>
      {can && <form className="mt-5 flex max-w-[480px] gap-2 rounded-panel bg-white p-1.5 shadow-[0_10px_28px_rgb(23_31_19/0.14)]" onSubmit={(e) => { e.preventDefault(); next(); }}>
        <div className="min-w-0 flex-1"><Field focus label="Website" inputMode="url" placeholder="example.com" height="h-11" className="!border-0 !bg-white text-[16px] !text-[#171f13]" value={address} onChange={setAddress} autoCapitalize="none" spellCheck={false} /></div>
        <button type="submit" className={cx(hillButton, "bg-[#171f13] text-white hover:bg-[#2b3525]")}>Next<Icon name="arrow-right" size={13} /></button>
      </form>}
    </>} />
  );
}
