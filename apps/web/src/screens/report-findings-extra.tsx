"use client";
// More ways to read a report's findings: grouped by page, area or severity, on a board of reach against effort, exported
// as CSV, and, in a retest, the old and new screens side by side.
import { useMemo, type ReactNode } from "react";
import { completed, everyVisit, quadrantOf, title, WIDE_REACH, type Finding, type Quadrant, type Run, type Visit } from "@climbos/engine";
import { useData, type Answer } from "@/lib/call";
import { useWords, useRunHost } from "@/lib/test-types";
import { findingsCsv, groupFindings, pairOf, type By, type Pair } from "@/lib/findings";
import { day, plural } from "@/lib/format";
import { Button, cx, Icon, Notice, Select, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { severity as look } from "./problems";
import { usePref } from "./projects";
import { StepPicture, type Stored } from "./test";

type Problem = Answer<"problems.list">[number];
type View = "list" | "board";
const BY: Record<By, string> = { rank: "Worst first", page: "Page", area: "Area", severity: "Severity" };

/** The findings tab: a bar to choose how to see them, then the list in groups or the board. */
export function FindingsView({ run, id, all, card }: { run: Run; id: string; all: Finding[]; card: (f: Finding) => ReactNode }) {
  const [view, setView] = usePref<View>("climbos.findings.view", "list"), [by, setBy] = usePref<By>("climbos.findings.by", "rank"), { team } = useApp(), w = useWords();
  const host = useRunHost(run), { data: problems } = useData("problems.list", host ? { team, host } : null), { data: t } = useData("teams.get", { team });
  const groups = useMemo(() => groupFindings(run, all, by), [run, all, by]);
  const open = (f: Finding) => { setView("list"); requestAnimationFrame(() => document.getElementById(f.id)?.scrollIntoView({ block: "start", behavior: "smooth" })); };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <p className="mr-auto text-fg-2">{all.length === 1 ? "One problem." : `${all.length} problems.`} A problem only one {w.one} hit can still be real.</p>
        <Select label="View" value={view} options={["list", "board"] as View[]} title={(v) => (v === "list" ? "List" : "Impact vs effort")} onChange={setView} className="w-44" />
        {view === "list" && <Select label="Group by" value={by} options={Object.keys(BY) as By[]} title={(b) => (b === "rank" ? BY.rank : `By ${BY[b].toLowerCase()}`)} onChange={setBy} className="w-40" />}
        <Button icon="arrow-up-from-bracket" onClick={() => saveCsv(`${host ?? run.setup.subject?.title ?? "Report"} findings.csv`, findingsCsv(run, id, all, problems ?? [], t?.people ?? [], location.origin))}>CSV</Button>
      </div>
      {view === "board" ? <Board run={run} all={all} open={open} /> : groups.map((g) => (
        <section key={g.name || "all"} className="flex flex-col gap-3">
          {g.name && <h2 className="flex items-baseline gap-2 pt-2 text-section-title"><span className={cx(g.name.startsWith("/") && "font-mono text-ui")}>{g.name}</span><span className="text-meta font-normal tabular-nums text-fg-2">{plural(g.findings.length, "problem")}</span></h2>}
          {g.findings.map(card)}
        </section>
      ))}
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

/** Where a problem stands across tests, in one line: first seen, how often, whether it came back, who owns it. */
export function statusLine(p: Problem) {
  const parts = [`First seen ${day(p.first)}`, p.times > 1 ? `in ${plural(p.times, "test")}` : "in this test only"];
  if (p.back) parts.push("came back after it was marked fixed");
  if (p.missed) parts.push(`not seen in the last ${p.missed === 1 ? "test" : plural(p.missed, "test")}`);
  return parts.join(" · ");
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
