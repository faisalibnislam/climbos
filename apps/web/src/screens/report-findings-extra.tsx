"use client";
// More ways to read a report's findings: grouped by page, area or severity, on a board of reach against effort, exported
// as CSV, and, in a retest, the old and new screens side by side.
export { statusLine } from "./problem-looks";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { byParts, completed, everyVisit, quadrantOf, title, WIDE_REACH, type Finding, type Quadrant, type Run, type Severity, type Visit } from "@climbos/engine";
import { calm } from "@/lib/calm";
import { useData } from "@/lib/call";
import { filedAs } from "@/lib/called";
import { useWords, useRunHost } from "@/lib/test-types";
import { findingsCsv, groupFindings, pairOf, type By, type Pair } from "@/lib/findings";
import { day, plural } from "@/lib/format";
import { Button, cx, Icon, Notice, Select, Tag, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { severity as look } from "./problem-looks";
import { usePref } from "./project-bits";
import { StepPicture, type Stored } from "./test";

type View = "list" | "board";
const SEVERITIES: Severity[] = ["critical", "high", "medium", "low"];
const BY: Record<By, string> = { rank: "Worst first", page: "Page", area: "Area", severity: "Severity" };

const ANY = "any";
/** Whether there is room for the chosen problem beside the list. Without it, the problem opens under its row. */
function useBeside(least: number) {
  const box = useRef<HTMLDivElement>(null), [beside, setBeside] = useState(true);
  useLayoutEffect(() => { const el = box.current; if (!el || typeof ResizeObserver === "undefined") return; const fit = () => { if (el.clientWidth) setBeside(el.clientWidth >= least); }, seen = new ResizeObserver(fit); fit(); seen.observe(el); return () => seen.disconnect(); }, [least]);
  return { box, beside };
}
const asked = (all: Finding[]) => { const id = typeof location === "undefined" ? "" : decodeURIComponent(location.hash.slice(1)); return all.find((f) => f.id === id)?.id ?? null; };
const COLUMNS = "grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-3 @min-[560px]/problems:grid-cols-[1.5rem_minmax(0,1fr)_5.5rem_3.5rem_4.5rem] @min-[820px]/problems:grid-cols-[1.5rem_minmax(0,1fr)_5.5rem_7.5rem_3.5rem_4.5rem]";

/** The Problems tab: a list with the chosen problem and its proof beside it, or a board of reach against effort. */
export function FindingsView({ run, id, all, card }: { run: Run; id: string; all: Finding[]; card: (f: Finding) => ReactNode }) {
  const [view, setView] = usePref<View>("climbos.findings.view", "list"), [by, setBy] = usePref<By>("climbos.findings.by", "rank"), [only, setOnly] = useState<Severity | typeof ANY>(ANY), { team } = useApp(), w = useWords(), { box, beside } = useBeside(940);
  const host = useRunHost(run), { data: problems } = useData("problems.list", host ? { team, host } : null), { data: t } = useData("teams.get", { team });
  const shown = useMemo(() => all.filter((f) => only === ANY || f.severity === only), [all, only]), groups = useMemo(() => groupFindings(run, shown, by), [run, shown, by]), kinds = useMemo(() => SEVERITIES.filter((s) => all.some((f) => f.severity === s)), [all]);
  const [picked, setPicked] = useState<string | null>(() => asked(all)), list = groups.flatMap((g) => g.findings), n = completed(run).length;
  // Beside the list there is always one open. Under it, only the one someone pressed.
  const chosen = list.find((f) => f.id === picked) ?? (beside ? list[0] : undefined);
  // A link to a problem, from another page or a comment, opens it here.
  useEffect(() => { const hear = () => { const f = asked(all); if (f) { setView("list"); setOnly(ANY); setPicked(f); } }; if (asked(all)) hear(); addEventListener("hashchange", hear); return () => removeEventListener("hashchange", hear); }, [all]); // eslint-disable-line react-hooks/exhaustive-deps -- the setters never change
  const pick = (f: Finding) => { const off = !beside && picked === f.id; setPicked(off ? null : f.id); history.replaceState(history.state, "", `${location.pathname}${location.search}${off ? "" : `#${f.id}`}`); };
  const open = (f: Finding) => { setView("list"); setOnly(ANY); setPicked(f.id); requestAnimationFrame(() => document.getElementById(f.id)?.scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" })); };
  return (
    <div ref={box} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <p className="min-w-0 flex-1 basis-full text-fg-2 @min-[880px]/page:basis-64">Worst first. A problem only one {w.one} hit can still be real.</p>
        {view === "list" && kinds.length > 1 && <Select label="Show" value={only} options={[ANY, ...kinds] as (Severity | typeof ANY)[]} title={(s) => (s === ANY ? "Every severity" : title("severity", s))} onChange={setOnly} className="w-40" />}
        {view === "list" && <Select label="Group by" value={by} options={Object.keys(BY) as By[]} title={(b) => (b === "rank" ? BY.rank : `By ${b === "page" && byParts(run) ? "part" : BY[b].toLowerCase()}`)} onChange={setBy} className="w-36" />}
        <Select label="View" value={view} options={["list", "board"] as View[]} title={(v) => (v === "list" ? "List" : "Impact vs effort")} onChange={setView} className="w-40" />
        <Button icon="arrow-up-from-bracket" onClick={() => saveCsv(`${run.setup.subject ? filedAs({ host: host ?? "" }, run.setup.subject) : host ?? "Report"} findings.csv`, findingsCsv(run, id, all, problems ?? [], t?.people ?? [], location.origin))}>CSV</Button>
      </div>
      {view === "board" ? <Board run={run} all={all} open={open} /> : (
        <div className={cx("grid grid-cols-[minmax(0,1fr)] items-start gap-5", beside && "grid-cols-[minmax(0,1fr)_minmax(0,400px)]")}>
          <div className="@container/problems overflow-hidden rounded-card border border-line-2 bg-surface">
            <div aria-hidden className={cx(COLUMNS, "hidden border-b border-line-2 px-4 py-2 text-meta text-fg-2 @min-[560px]/problems:grid")}><span /><span>Problem</span><span>Severity</span><span className="hidden @min-[820px]/problems:block">Area</span><span className="pr-2 text-right">Of {n}</span><span>Fix</span></div>
            {groups.map((g) => (
              <section key={g.name || "all"}>
                {g.name && <h2 className="flex items-baseline gap-2 border-b border-line bg-surface-2 px-4 py-2 font-semibold"><span className={cx("min-w-0 truncate", g.name.startsWith("/") && "font-mono")}>{g.name}</span><span className="shrink-0 text-meta font-normal tabular-nums text-fg-2">{plural(g.findings.length, "problem")}</span></h2>}
                <ul>{g.findings.map((f) => { const on = chosen?.id === f.id, s = look[f.severity]; return (
                  <li key={f.id} id={f.id} className="scroll-mt-4 border-b border-line last:border-b-0">
                    <button type="button" aria-expanded={beside ? undefined : on} aria-pressed={beside ? on : undefined} onClick={() => pick(f)} className={cx(COLUMNS, "min-h-11 w-full px-4 py-2.5 text-left outline-offset-[-2px]", on ? "bg-lime-soft" : "hover:bg-hover")}>
                      <span className="tabular-nums text-fg-3">{all.indexOf(f) + 1}</span>
                      <span className={cx("min-w-0 text-pretty break-words", on && "font-medium")}>{f.title}<span className="mt-0.5 block text-meta font-normal tabular-nums text-fg-2 @min-[820px]/problems:hidden">{title("finding", f.area)}<span className="@min-[560px]/problems:hidden">, {f.visitors.length} of {n}, {f.effort} fix</span></span></span>
                      <span><Tag text={title("severity", f.severity)} tone={s.tone} /></span>
                      <span className="hidden truncate text-fg-2 @min-[820px]/problems:block">{title("finding", f.area)}</span>
                      <span className="hidden pr-2 text-right tabular-nums @min-[560px]/problems:block">{f.visitors.length}</span>
                      <span className="hidden capitalize text-fg-2 @min-[560px]/problems:block">{f.effort}</span>
                    </button>
                    {!beside && on && <div className="border-t border-line p-4">{card(f)}</div>}
                  </li>
                ); })}</ul>
              </section>
            ))}
          </div>
          {beside && chosen && <aside aria-label={chosen.title} className="sticky top-0 max-h-[calc(100dvh-190px)] overflow-y-auto rounded-card border border-line-3 bg-surface p-5">{card(chosen)}</aside>}
        </div>
      )}
    </div>
  );
}

const QUADRANTS: { id: Quadrant; name: string; note: string }[] = [
  { id: "quick", name: "Quick wins", note: "Many hit it, and the fix is small" },
  { id: "big", name: "Big bets", note: "Many hit it, and the fix takes work" },
  { id: "minor", name: "Small fixes", note: "Few hit it, and the fix is small" },
  { id: "later", name: "Later", note: "Few hit it, and the fix takes work" },
];
/** Reach against effort, two by two. Each quadrant is named in words, so nothing rests on colour. */
function Board({ run, all, open }: { run: Run; all: Finding[]; open: (f: Finding) => void }) {
  const n = completed(run).length, share = `${Math.round(WIDE_REACH * 100)}%`, w = useWords();
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-[auto_1fr_1fr] gap-2">
        <span />
        <p className="text-center text-meta font-medium text-fg-2">Small effort</p>
        <p className="text-center text-meta font-medium text-fg-2">Medium or large effort</p>
        {(["wide", "narrow"] as const).map((row) => (
          <div key={row} className="contents">
            <p className="flex w-6 items-center justify-center text-meta font-medium text-fg-2 [writing-mode:vertical-rl] rotate-180">{row === "wide" ? `Reach ${share} or more` : `Reach under ${share}`}</p>
            {QUADRANTS.filter((q) => (row === "wide") === (q.id === "quick" || q.id === "big")).map((q) => {
              const here = all.filter((f) => quadrantOf(f, n) === q.id);
              return (
                <div key={q.id} className={cx("flex min-h-40 min-w-0 flex-col gap-2 rounded-card border p-3", q.id === "quick" ? "border-sage bg-lime-soft" : "border-line-2")}>
                  <div><p className="font-semibold">{q.name} <span className="font-normal tabular-nums text-fg-2">{here.length}</span></p><p className="text-meta text-fg-2">{q.note}</p></div>
                  <ul className="flex flex-col gap-1">
                    {here.map((f) => { const s = look[f.severity]; return (
                      <li key={f.id}><button type="button" onClick={() => open(f)} className="flex w-full items-start gap-2 rounded-control p-1.5 text-left hover:bg-hover">
                        <Icon name={s.icon} size={13} label={title("severity", f.severity)} className={cx("mt-0.5 shrink-0", s.tone === "red" ? "text-red" : s.tone === "amber" ? "text-amber" : "text-fg-3")} />
                        <span className="min-w-0 flex-1"><span className="block">{f.title}</span><span className="block text-caption tabular-nums text-fg-2">{title("severity", f.severity)} · {f.visitors.length} of {n} · {f.effort} effort</span></span>
                      </button></li>
                    ); })}
                  </ul>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <p className="text-meta text-fg-2">Reach is the share of {w.many} who hit a problem. Effort is the report’s estimate of the fix. Click a problem to read it.</p>
    </div>
  );
}

export function saveCsv(name: string, text: string) {
  // The mark at the start tells spreadsheets the file is UTF-8.
  const url = URL.createObjectURL(new Blob(["\ufeff", text], { type: "text/csv;charset=utf-8" })), a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** In a retest's report: before and after, side by side. */
export function BeforeAfter({ run, info }: { run: Run; info: Stored }) {
  const { team } = useApp(), w = useWords(), { data, error } = useData("runs.get", info.retestOf ? { team, uuid: info.retestOf } : null);
  const pair = useMemo(() => {
    if (!data || !info.retest) return null;
    const before = { ...(JSON.parse(data.body) as Run) };
    before.visits = everyVisit(before.setup, data.visits.map((v) => JSON.parse(v.body) as Visit));
    return pairOf(before, data.uuid, run, info.uuid, info.retest);
  }, [data, run, info]);
  if (!info.retestOf) return null;
  if (error) return <Notice text={error.message} />;
  if (!data) return <Waiting text="Finding the earlier screens" />;
  if (!pair) return null;
  const side = (label: string, s: Pair["before"] | null) => (
    <figure className="flex min-w-0 flex-col gap-1.5">
      <figcaption className="text-meta text-fg-2"><span className="font-semibold text-fg">{label}</span>{s && ` · ${day(s.date)} · ${s.visit.persona.name}`}</figcaption>
      {s ? <StepPicture run={s.uuid} visit={s.visit} step={s.step} className={cx("rounded-control border border-line-2", s.visit.device === "phone" ? "mx-auto h-90" : "w-full")} /> : <div className="grid aspect-[16/10] place-items-center rounded-control border border-dashed border-line-2 p-4 text-center text-meta text-fg-2">No {w.one} in the retest reached this page.</div>}
      {s?.step.act.comment && <p className="text-meta">“{s.step.act.comment}”</p>}
    </figure>
  );
  return <div className="mb-8 grid gap-4 sm:grid-cols-2">{side("Before", pair.before)}{side("After", pair.after)}</div>;
}
