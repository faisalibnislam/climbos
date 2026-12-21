"use client";
// The combined report's five lines: the combined grade, the widest problems across audiences, the best thing, what to do first, and what visitors did.
import { letter } from "@climbos/engine";
import type { MergedFinding, Part } from "@/lib/study";
import { studySummary } from "@/lib/study-summary";

export function StudySummary({ parts, merged, overall }: { parts: Part[]; merged: MergedFinding[]; overall: number | null }) {
  const x = studySummary(parts, merged);
  if (!x) return null;
  const rows: [string, React.ReactNode][] = [
    ["Grade", overall === null ? "No audience has a grade yet." : <><b>{letter(overall)}</b>, <span className="tabular-nums">{Math.round(overall)}</span> of 100 for all audiences.{x.weakest && <> Lowest: {x.weakest.name}, <span className="tabular-nums">{Math.round(x.weakest.grade)}</span>.</>}</>],
    ["Top problems", x.problems.length ? <ol className="m-0 flex list-decimal flex-col gap-1 pl-4">{x.problems.map((p) => <li key={p.key}>{p.title} <span className="text-meta tabular-nums text-fg-2">{p.hit} of {p.of}</span></li>)}</ol> : "No problems stood out."],
    ["Best thing", x.best ? <>{x.best.title}. <span className="text-fg-2">{x.best.detail}</span>{x.best.audience && <span className="text-meta text-fg-2"> ({x.best.audience})</span>}</> : "Nothing stood out."],
    ["Do first", x.first ? <>{x.first.title}. <span className="text-fg-2">{x.first.fix}</span></> : "Nothing urgent."],
    [x.people.who, <><span className="tabular-nums">{x.people.understood} of {x.people.noticed === null ? x.people.of : `the ${x.people.noticed} who noticed it`}</span> {x.people.got}, <span className="tabular-nums">{x.people.friction}</span> left because something was hard, and <span className="tabular-nums">{x.people.back}</span> {x.people.again}.</>],
  ];
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Summary">
      <h2 className="text-section-title">In five lines</h2>
      <dl className="m-0 rounded-card border border-line-2 px-4">{rows.map(([k, v], i) => <div key={k} className={`grid gap-1 py-2.5 sm:grid-cols-[8.5em_minmax(0,1fr)] sm:gap-3.5${i ? " border-t border-line" : ""}`}><dt className="font-semibold text-fg-2">{k}</dt><dd className="m-0 min-w-0 break-words">{v}</dd></div>)}</dl>
    </section>
  );
}
