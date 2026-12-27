"use client";
// More of the Groups tab: two traits crossed, high against low on one trait, and the traits most linked to problem exits.
// Counts come from the visits. Small samples are greyed and said to be small, and nothing here claims a cause.
import { useMemo, useState } from "react";
import { byParts, cellKey, crossed, FEW, ids, needsCaution, one, reportWords, split, struggled, title, TOO_FEW, TRAIT_NAMES, TRAITS, type GroupKind, type Run, type Tally, type Trait } from "@climbos/engine";
import { cx, Select, Slider } from "@/ui/kit";
import { wordsOf } from "@/lib/test-types";

const head = "border-b border-line-2 pb-2 text-meta font-medium text-fg-2";
const ORDER: Partial<Record<GroupKind, string[]>> = { age: ["18–29", "30–44", "45–59", "60+"], skill: ["Low", "Medium", "High"], patience: ["Low", "Medium", "High"], language: ids("english").map((x) => title("english", x)), need: ids("need").map((x) => title("need", x)) };
const name = (k: GroupKind) => (k === "audience" ? "Audience" : title("group", k));
const percent = (part: number, all: number) => (all ? `${Math.round((part / all) * 100)}%` : "–");

function Heading({ title: t, note }: { title: string; note: string }) {
  return <div><h2 className="text-section-title">{t}</h2><p className="text-meta text-fg-2">{note}</p></div>;
}

/** Everything below the Groups table. `kinds` are the same choices that table offers. */
export function GroupsExtra({ run, kinds, named }: { run: Run; kinds: GroupKind[]; named?: string[] }) {
  return <div className="flex flex-col gap-8 pt-4"><TwoWay run={run} kinds={kinds} named={named} /><HighLow run={run} /><Struggled run={run} /></div>;
}

function TwoWay({ run, kinds, named }: { run: Run; kinds: GroupKind[]; named?: string[] }) {
  const w = wordsOf(run.setup);
  const [rows, setRows] = useState<GroupKind>(kinds.includes("device") ? "device" : byParts(run) ? kinds.find((k) => k !== "age")! : kinds[0]!), [columns, setColumns] = useState<GroupKind>(kinds.includes("age") ? "age" : kinds[1] ?? kinds[0]!);
  const c = useMemo(() => crossed(run, rows, columns, (k) => (k === "audience" ? (named ?? []) : (ORDER[k] ?? []))), [run, rows, columns, named]);
  return (
    <section className="flex flex-col gap-3">
      <Heading title="Two traits at once" note={`Each cell: ${w.many}, and how many ${byParts(run) ? "stopped because something put them off" : "left because something was hard"}.`} />
      <div className="flex flex-wrap items-center gap-2.5"><Select label="Rows" value={rows} options={kinds} title={name} onChange={(k) => { setRows(k); if (k === columns) setColumns(kinds.find((x) => x !== k)!); }} /><span className="text-fg-2">by</span><Select label="Columns" value={columns} options={kinds.filter((k) => k !== rows)} title={name} onChange={setColumns} /></div>
      {rows === columns ? null : (
        <div tabIndex={0} role="group" aria-label="Table" className="overflow-x-auto rounded-card border border-line-2 p-4">
          <table className="w-full tabular-nums">
            <thead><tr><th className={cx(head, "text-left")}>{name(rows)}</th>{c.columns.map((col) => <th key={col} className={cx(head, "pl-4.5 text-right")}>{col}</th>)}</tr></thead>
            <tbody>{c.rows.map((r) => <tr key={r} className="[&>td]:pt-2"><td className="pr-3">{r}</td>{c.columns.map((col) => { const t = c.cells.get(cellKey(r, col))!; return <td key={col} className={cx("pl-4.5 text-right", t.count < FEW && "text-fg-2")}>{t.count ? <>{t.count}<span className="text-fg-2"> · {t.friction} left</span></> : "–"}</td>; })}</tr>)}</tbody>
          </table>
        </div>
      )}
      <div className="flex flex-col gap-1 text-meta text-fg-2">
        <p>Gray cells have fewer than {FEW} {w.many}. They describe those individuals, not a group.</p>
        {(needsCaution(rows) || needsCaution(columns)) && <p>Read this one with care: differences here can come from the AI model’s assumptions about people.</p>}
      </div>
    </section>
  );
}

const STEP = 5, LOW = 10;
function HighLow({ run }: { run: Run }) {
  const w = wordsOf(run.setup), { hides, it, parts } = reportWords(run), sure = (t: Tally) => t.noticed ?? t.count;
  const [trait, setTrait] = useState<Trait>("patience"), [at, setAt] = useState(50), { low, high } = useMemo(() => split(run, trait, at), [run, trait, at]);
  const row = (label: string, t: Tally) => <tr className={cx("[&>td]:pt-2", sure(t) < FEW && "text-fg-2")}><td>{label}</td>{[t.count, ...(hides ? [t.noticed] : []), t.understood, t.friction, percent(t.friction, t.count), sure(t) ? one(t.clarity) : "–", sure(t) ? one(t.ease) : "–", sure(t) ? one(t.trust) : "–"].map((v, n) => <td key={n} className="pl-4.5 text-right">{v}</td>)}</tr>;
  return (
    <section className="flex flex-col gap-3">
      <Heading title="High against low" note={`Split ${w.many} on one trait, from 0 to 100, and compare the two sides.`} />
      <div className="flex flex-wrap items-center gap-4">
        <Select label="Trait" value={trait} options={TRAITS} title={(t) => TRAIT_NAMES[t]} onChange={setTrait} />
        <div className="flex min-w-60 flex-1 items-center gap-3"><span className="text-fg-2">Split at</span><Slider label="Split at" value={(at - LOW) / STEP} max={(90 - LOW) / STEP} valueText={String(at)} onChange={(n) => setAt(LOW + n * STEP)} className="flex-1" /><span className="w-8 text-right tabular-nums">{at}</span></div>
      </div>
      <div tabIndex={0} role="group" aria-label="Table" className="overflow-x-auto rounded-card border border-line-2 p-4"><table className="w-full tabular-nums"><thead><tr><th className={cx(head, "text-left")}>{TRAIT_NAMES[trait]}</th>{[w.Many, ...(hides ? [`Noticed the ${it}`, `Could say what it ${it === "ad" ? "offers" : "was for"}`] : [parts ? "Could say what it is about" : "Understood"]), parts ? "Put off" : "Problem exits", "Share", "Clarity", "Ease", "Trust"].map((h) => <th key={h} className={cx(head, "pl-4.5 text-right")}>{h}</th>)}</tr></thead>
        <tbody>{row(`Below ${at}`, low)}{row(`${at} and above`, high)}</tbody></table></div>
      <p className="text-meta text-fg-2">Ratings are out of 5{hides && ` and come only from ${w.many} who noticed the ${it}`}.{(sure(low) < FEW || sure(high) < FEW) ? ` One side has fewer than ${FEW} ${w.many}${hides ? ` who noticed the ${it}` : ""}, so it describes individuals.` : ""} The traits are the ones each {w.one} was given, not measured.</p>
    </section>
  );
}

function Struggled({ run }: { run: Run }) {
  const w = wordsOf(run.setup), parts = byParts(run);
  const links = useMemo(() => struggled(run), [run]), shown = links.filter((l) => l.gap > 0).slice(0, 6), ranked = shown.filter((l) => !l.small);
  return (
    <section className="flex flex-col gap-3">
      <Heading title={parts ? "Who was put off most" : "Who struggled most"} note={`Traits where one side ${parts ? "stopped because something put them off" : "left because something was hard"} more often than the other.`} />
      {!shown.length ? <p className="text-fg-2">No trait stood out: {parts ? "those it put off" : "problem exits"} were spread evenly, or there were none.</p> : (
        <ol className="flex flex-col divide-y divide-line-2 rounded-card border border-line-2">
          {shown.map((l) => (
            <li key={l.id} className={cx("flex flex-wrap items-baseline gap-x-4 gap-y-1 p-3", l.small && "text-fg-2")}>
              <span className="min-w-44 font-semibold">{l.name}</span>
              <span className="min-w-0 flex-1 basis-72 tabular-nums">{percent(l.highFriction, l.highCount)} of those {l.high} {parts ? "were put off" : "left over a problem"} ({l.highFriction} of {l.highCount}), against {percent(l.lowFriction, l.lowCount)} of those {l.low} ({l.lowFriction} of {l.lowCount}).</span>
              <span className="text-meta">{l.small ? `Too few to say: fewer than ${TOO_FEW} on one side` : l.clear ? "A clear gap" : "Could be chance"}</span>
            </li>
          ))}
        </ol>
      )}
      <p className="text-meta text-fg-2">{ranked.length ? `“A clear gap” means it is larger than chance would usually give with this many ${w.many}. ` : ""}These are links in simulated visits, not causes: a trait can travel with another one, and simulated {w.many} don’t predict what real people will do. Gender and income are left out.</p>
    </section>
  );
}
