"use client";
import { useState } from "react";
import type { SubjectType } from "@climbos/engine";
import { call, refresh, useAct, useData } from "@/lib/call";
import { isRate, measureName, measuresFor, nothingYet, simLine, simMissing, type Measure } from "@/lib/measures";
import { namesOfSides } from "@/lib/side-names";
import { useWords } from "@/lib/test-types";
import { Button, Card, Confirm, Field, IconButton, Notice, readNumber, Row, Select, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";
import { FetchResults } from "./real-results-fetch";

const Pad2 = ({ children }: { children: React.ReactNode }) => <div className="p-4">{children}</div>;
const again = () => refresh("outcomes.forRun", "outcomes.score", "outcomes.byType");
const LISTED = 200;

/** The sides of a comparison that are still there, with their names by number, or undefined while they load. */
function useSides(pair: string | null, sides: number) {
  const { team } = useApp(), { data: list, error } = useData("runs.list", pair && sides >= 2 ? { team, limit: LISTED } : null), here = (list ?? []).filter((r) => r.pair === pair);
  // An old comparison isn't in the list any more, so it is asked for directly. A shorter list that isn't cut (`more`) holds every test: what it lacks was deleted.
  const old = list !== undefined && (list.length >= LISTED || list.some((r) => r.more)) && here.length < sides, { data: asked, error: lost } = useData("runs.pair", pair && old ? { team, pair } : null);
  if (sides < 2 || error || lost) return { names: new Map<number, string>(), tests: [] };
  if (!list || (old && !asked)) return undefined;
  const rows = asked ?? here, names = namesOfSides(rows);
  return { names, tests: [...rows].sort((a, b) => a.side - b.side).map((r) => ({ uuid: r.uuid, name: names.get(r.side) ?? "", subject: r.title ?? "" })) };
}

/** What really happened, beside what the simulated people did. Rates are listed, never turned into a forecast. */
export function RealResults({ uuid, pair, title = "", battle = false }: { uuid: string; pair: string | null; /** Buyers chose between several websites, which no ad account knows of. */ battle?: boolean; /** What the test’s subject is called: an email’s subject line. */ title?: string }) {
  const { team, role } = useApp(), w = useWords(), { data, error } = useData("outcomes.forRun", { team, uuid }), compared = useSides(pair, data?.sides ?? 0), names = compared?.names;
  const [picked, setPicked] = useState<Measure | null>(null), [typed, setTyped] = useState(""), [gone, setGone] = useState<string | null>(null), [won, setWon] = useState<number | null>(null), [note, setNote] = useState("");
  const { busy, error: failed, act } = useAct(), type = (data?.subject ?? "website") as SubjectType, options = measuresFor(type, names?.size ?? 0, battle), measure = picked && options.includes(picked) ? picked : options[0]!;
  const sides = [...(names?.keys() ?? [])], side = won !== null && sides.includes(won) ? won : sides[0], called = (n: number) => names?.get(n) ?? `Side ${n + 1}`;
  // Nothing is a rate until someone types one: an empty field isn’t 0%.
  const rate = readNumber(typed), value = rate === null ? null : Math.min(100, rate);
  const save = () => void act(async () => {
    await call("outcomes.add", { team, uuid, measure, ...(isRate(measure) ? { value: value! } : {}), ...(measure === "winner" ? { winnerSide: side } : {}), note });
    setNote(""); setTyped(""); again();
  });
  const says = (o: NonNullable<typeof data>["outcomes"][number]) => (o.measure === "winner" ? `${called(o.winnerSide ?? 0)} won` : isRate(o.measure) ? `${measureName(o.measure, type)}: ${o.value}%` : "");
  // The people on an ad's landing page are only those who clicked the ad, so their rate can't be set against other websites'.
  const landing = Boolean(pair) && data?.sides === 0 && data.side === 1;
  return (
    <div className="mt-8">
      <Card title="Real results" note={`Simulated ${w.many} don’t predict real results. What they did is listed beside each real rate so you can compare the two.${landing ? ` These ${w.many} are only the people who clicked your ad, so this page’s numbers are shown here but the page isn’t counted in how often climbOS pointed the same way.` : ""}`}>
        {error ? <Pad2><Notice text={error.message} /></Pad2> : !data || !names ? <Pad2><Waiting text="Looking for results" /></Pad2> : <>
          {data.outcomes.map((o) => (
            <Row key={o.id} title={says(o) || o.note} note={says(o) ? <>{isRate(o.measure) && <span className="block tabular-nums">{simLine(o.measure, data.signals, w, type) ?? simMissing(o.measure, data.signals, w)}</span>} {o.note && <span className="block">{o.note}</span>}</> : undefined}>
              {(o.mine || data.canRemoveAny) && <IconButton name="trash" title="Remove this result" disabled={busy} onClick={() => setGone(o.id)} />}
            </Row>
          ))}
          {data.grade !== null && <Row title={`${w.Many}’ grade: ${Math.round(data.grade)}`} note={`What the simulated ${w.many} said, beside what happened.`} />}
          {!data.outcomes.length && <Row title="Nothing added yet" note={nothingYet(type, names.size, battle)} />}
        </>}
        {data && compared && !battle && <FetchResults uuid={uuid} type={type} subject={title} sides={compared.tests} added={again} />}
        {spends(role) && data && names && <div className="flex flex-wrap items-center gap-2 p-4">
          <Select label="What happened" value={measure} options={options} title={(m) => measureName(m, type)} onChange={setPicked} className="w-44" />
          {isRate(measure) && <span className="flex items-center gap-1.5"><Field label="Rate in percent" inputMode="decimal" placeholder="2.5" maxLength={6} value={typed} onChange={setTyped} onBlur={() => setTyped(value === null ? "" : String(value))} className="!w-20 text-right tabular-nums" /><span className="text-fg-2">%</span></span>}
          {measure === "winner" && side !== undefined && <Select label="Winning side" value={side} options={sides} title={called} onChange={setWon} className="w-40" />}
          <Field label="Note" value={note} onChange={setNote} placeholder={measure === "other" ? "What happened" : "Where it came from (optional)"} maxLength={300} className="min-w-40 flex-1" />
          <Button kind="primary" disabled={busy || (isRate(measure) && value === null) || (measure === "other" && !note.trim())} onClick={save}>Add result</Button>
        </div>}
      </Card>
      <Confirm open={gone !== null} title="Remove this result?" text="It goes away for the whole team. You can add it again." actions={[{ title: "Remove", danger: true, onClick: () => { const id = gone!; void act(async () => { await call("outcomes.remove", { team, id: id as never }); again(); }); } }]} onClose={() => setGone(null)} />
      {failed && <div className="mt-2"><Notice text={failed} /></div>}
    </div>
  );
}
