"use client";
import { useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { useWords } from "@/lib/test-types";
import { Button, Card, Field, IconButton, Notice, NumberField, Row, Select, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";

const MEASURES = ["winner", "openRate", "clickRate", "replyRate", "conversionRate", "other"] as const;
type Measure = (typeof MEASURES)[number];
const NAME: Record<Measure, string> = { winner: "Which side won", openRate: "Open rate", clickRate: "Click rate", replyRate: "Reply rate", conversionRate: "Conversion rate", other: "Something else" };
const isRate = (m: Measure) => m.endsWith("Rate");

const Pad2 = ({ children }: { children: React.ReactNode }) => <div className="p-4">{children}</div>;

/** What really happened, beside what the simulated readers said. Rates are listed, never turned into a forecast. */
export function RealResults({ uuid, pair }: { uuid: string; pair: string | null }) {
  const { team, role } = useApp(), w = useWords(), { data, error } = useData("outcomes.forRun", { team, uuid });
  const [measure, setMeasure] = useState<Measure>(pair ? "winner" : "clickRate"), [value, setValue] = useState(0), [side, setSide] = useState(0), [note, setNote] = useState("");
  const { busy, error: failed, act } = useAct(), can = spends(role), options = MEASURES.filter((m) => pair || m !== "winner");
  const save = () => void act(async () => {
    await call("outcomes.add", { team, uuid, measure, ...(isRate(measure) ? { value } : {}), ...(measure === "winner" ? { winnerSide: side } : {}), note });
    setNote(""); refresh("outcomes.forRun", "outcomes.score");
  });
  const says = (o: NonNullable<typeof data>["outcomes"][number]) => o.measure === "winner" ? (o.winnerSide === 0 ? "Your own side won" : "The other side won") : isRate(o.measure as Measure) ? `${NAME[o.measure as Measure]}: ${o.value}%` : "";
  return (
    <div className="mt-8">
      <Card title="Real results" note={`Simulated ${w.many} don’t predict real results. This shows how often they pointed the same way.`}>
        {error ? <Pad2><Notice text={error.message} /></Pad2> : !data ? <Pad2><Waiting text="Looking for results" /></Pad2> : <>
          {data.outcomes.map((o) => (
            <Row key={o.id} title={says(o) || o.note} note={says(o) ? o.note : undefined}>
              {(o.mine || data.canRemoveAny) && <IconButton name="trash" title="Remove this result" disabled={busy} onClick={() => void act(async () => { await call("outcomes.remove", { team, id: o.id }); refresh("outcomes.forRun", "outcomes.score"); })} />}
            </Row>
          ))}
          {data.grade !== null && <Row title={`${w.Many}’ grade: ${Math.round(data.grade)}`} note="What the simulated readers said, beside what happened." />}
          {!data.outcomes.length && <Row title="Nothing added yet" note="Add what happened once the real thing ran, such as the winner or a click rate." />}
        </>}
        {can && <div className="flex flex-wrap items-center gap-2 p-4">
          <Select label="What happened" value={measure} options={options} title={(m) => NAME[m]} onChange={setMeasure} className="w-44" />
          {isRate(measure) && <NumberField label="Rate in percent" value={value} min={0} max={100} onChange={setValue} />}
          {measure === "winner" && <Select label="Winning side" value={side} options={[0, 1] as const} title={(s) => (s === 0 ? "Your own side" : "The other side")} onChange={setSide} className="w-40" />}
          <Field label="Note" value={note} onChange={setNote} placeholder={measure === "other" ? "What happened" : "Where it came from (optional)"} maxLength={300} className="min-w-40 flex-1" />
          <Button kind="primary" disabled={busy || (measure === "other" && !note.trim())} onClick={save}>Add result</Button>
        </div>}
      </Card>
      {failed && <div className="mt-2"><Notice text={failed} /></div>}
    </div>
  );
}
