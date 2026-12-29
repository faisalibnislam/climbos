"use client";
import { useMemo } from "react";
import { everyVisit, faceUrl, hiddenAs, kindOf, panelCss, panelFigures, remembering, type Run, type Visit } from "@climbos/engine";
import { useData } from "@/lib/call";
import { plural } from "@/lib/format";
import { ButtonLink, Notice, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { Chart } from "./chart";

/** On a report a panel made: what changed for the people who were there last time. */
export function PanelChange({ run, uuid }: { run: Run; uuid: string }) {
  const { team } = useApp(), mine = run.setup.remembers !== undefined, trial = run.setup.condition !== undefined, { data: earlier, error } = useData("panels.previous", mine && !trial ? { team, uuid } : null), { data, error: lost } = useData("runs.get", earlier ? { team, uuid: earlier } : null);
  const before = useMemo(() => { if (!data) return null; const r = JSON.parse(data.body) as Run; return { ...r, visits: everyVisit(r.setup, data.visits.map((v) => JSON.parse(v.body) as Visit)) }; }, [data]);
  const figures = useMemo(() => (before ? panelFigures(before, run, (id) => faceUrl(id)) : ""), [before, run]);
  if (!mine) return null;
  const n = remembering(run.setup), problem = error ?? lost;
  return (
    <div className="mb-6 flex flex-col items-start gap-3 rounded-card border border-line-2 bg-surface p-4">
      {trial ? <p>A test with a trial condition isn’t compared with others.</p> : problem ? <Notice text={problem.message} /> : earlier === undefined || (earlier && !before) ? <Waiting className="w-full" text="Finding the panel’s earlier test" />
        : !earlier ? <p>There is no earlier test of this kind to compare with.</p>
        : figures ? <div className="w-full"><style>{panelCss}</style><Chart html={`<div class=rf>${figures}</div>`} /></div> : <p>{hiddenAs(kindOf(run.setup)) ? "Nobody noticed it both times" : "Nobody finished both tests"}, so there is nothing to compare.</p>}
      {n > 0 && <p className="text-meta tabular-nums text-fg-2">{n} of {plural(run.setup.personas.length, "person", "people")} remembered an earlier visit.</p>}
      {earlier && <ButtonLink size="small" href={`/app/tests/${earlier}`}>Open the earlier report</ButtonLink>}
    </div>
  );
}
