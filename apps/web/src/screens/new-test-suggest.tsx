"use client";
// Suggested audiences in New test: the team's groups that fit what is tested, and one new group described for it.
import { useEffect, useRef, useState } from "react";
import type { Persona, SubjectType } from "@climbos/engine";
import { call, refresh, useAct } from "@/lib/call";
import { About, plural } from "@/lib/format";
import type { Suggestion } from "@/server/suggest";
import { Button, Card, Field, Notice, Pad, Row, Tag, Waiting } from "@/ui/kit";
import type { TeamId } from "./app";

/** What is about to be tested, as far as it can be read. */
export type Tested = { host: string; type: SubjectType; url?: string; words?: string };
/** People in the new group: enough for two thirds of all tests, and quick to write. */
const NEW = 25;
type Got = { data?: Suggestion; error?: string; wait?: Promise<void> };
/** Kept while the app is open, so going back and forth between steps never asks twice. */
const kept = new Map<string, Got>();
const keyOf = (team: string, of: Tested) => JSON.stringify([team, of.host, of.type, of.url ?? "", of.words ?? ""]);

/** Asks once for each thing tested, as soon as `on`. */
export function useSuggestion(team: TeamId, of: Tested | null, on: boolean) {
  const key = of && on ? keyOf(team, of) : null, [, draw] = useState(0), got = key ? kept.get(key) : undefined;
  const ask = (more: { about?: string; again?: boolean } = {}) => {
    if (!key || !of) return;
    const now: Got = { data: more.about !== undefined || more.again ? kept.get(key)?.data : undefined };
    now.wait = call("people.suggest", { team, ...of, ...more }).then((data) => { kept.set(key, { data }); refresh("credits.balance"); }, (e: unknown) => { kept.set(key, { data: now.data, error: e instanceof Error ? e.message : "climbOS couldn’t suggest anyone just now." }); }).then(() => draw((n) => n + 1));
    kept.set(key, now); draw((n) => n + 1);
  };
  const first = useRef(ask); first.current = ask;
  useEffect(() => { if (!key) return; const had = kept.get(key); if (!had) first.current(); else void had.wait?.then(() => draw((n) => n + 1)); }, [key]);
  return { got, ask };
}

export type SuggestProps = {
  team: TeamId; of: Tested; got: Got | undefined; ask: (more: { about?: string; again?: boolean }) => void;
  /** The groups there are, by id, and which are chosen. */ sets: { id: string; name: string; people: unknown[] }[]; chosen: string[]; onChoose: (id: string) => void;
  /** Writes the new group and uses it. */ onMade: (id: string) => void; /** What writing people costs, once known. */ cost: ((count: number) => number) | null;
  /** What the people are called, such as visitors. */ many: string;
};
export function SuggestedAudiences({ team, of, got, ask, sets, chosen, onChoose, onMade, cost, many }: SuggestProps) {
  const data = got?.data, said = data?.about ?? "", [line, setLine] = useState<string | null>(null), typed = line ?? said, { busy, error, act } = useAct(), looking = Boolean(got?.wait);
  // Written once: a save that fails is tried again with the same people, and nobody pays twice.
  const written = useRef<{ who: string; id: string; people: Persona[] } | null>(null), work = useRef<AbortController | null>(null);
  useEffect(() => () => work.current?.abort(), []);
  const say = () => { if (typed.trim() !== said && !looking) { ask({ about: typed.trim() }); setLine(null); } };
  const fresh = data && !("unread" in data) ? data.fresh : null, made = fresh?.made && sets.find((s) => s.id === fresh.made);
  const write = () => act(async () => {
    const f = fresh!, stop = (work.current = new AbortController());
    if (written.current?.who !== f.who) written.current = { who: f.who, id: crypto.randomUUID(), people: (await call("people.write", { team, audience: f.who, count: NEW, ...(of.type === "website" ? {} : { type: of.type }) }, stop.signal)).people };
    const { id, people } = written.current;
    await call("people.save", { team, id, name: f.name, about: f.who.length <= 200 ? f.who : `${f.who.slice(0, 199).replace(/\s+\S*$/, "")}…`, people });
    await call("people.suggested", { team, host: of.host, type: of.type, id }).catch(() => undefined);
    kept.set(keyOf(team, of), { data: { ...(data as Exclude<Suggestion, { unread: true }>), fresh: { ...f, made: id } } });
    refresh("runs.sets", "credits.balance"); onMade(id);
  });
  const groupRow = (id: string, why: string) => {
    const g = sets.find((s) => s.id === id), on = chosen.includes(id), times = data && !("unread" in data) ? data.tested[id] : undefined;
    return g && <Row key={id} title={g.name} note={why}>
      <span className="shrink-0 text-meta tabular-nums text-fg-2">{plural(g.people.length, "person", "people")}{times ? ", tested before" : ""}</span>
      <Button size="small" icon={on ? "check" : "plus"} aria-pressed={on} aria-label={`${on ? "Chosen" : "Use"}: ${g.name}`} onClick={() => onChoose(id)}>{on ? "Chosen" : "Use"}</Button>
    </Row>;
  };
  return (
    <Card title="Suggested for this test" note={data && !("unread" in data) ? data.offers : undefined} action={data && !looking && <Button size="small" kind="ghost" icon="rotate-left" onClick={() => ask({ again: true })}>Suggest again</Button>}>
      {looking && <Pad><Waiting now text={data ? "Looking for better matches" : of.type === "website" ? "Reading the website to see who it is for" : "Working out who it is for"} /></Pad>}
      {!looking && got?.error && <Pad><Notice tone="amber" text={got.error}><Button size="small" onClick={() => ask({})}>Try again</Button></Notice></Pad>}
      {!looking && data && ("unread" in data ? <Pad><p className="text-fg-2">climbOS couldn’t read it. Say who your customers are below, and it can still suggest people.</p></Pad> : <>
        {data.picks.map((p) => groupRow(p.id, p.why))}
        {fresh && (made ? groupRow(made.id, fresh.why) : <Row title={<span className="flex items-center gap-2">{fresh.name}<Tag text="New" tone="green" /></span>} note={fresh.why}>
          <Button size="small" icon="sparkles" disabled={busy || !cost} onClick={() => void write()}>{busy ? "Writing…" : `Write ${NEW} people`}</Button>
        </Row>)}
        {fresh && !made && <Pad className="flex flex-col gap-2">
          <p className="text-fg-2">{fresh.who}</p>
          {busy ? <Waiting text={`Claude is writing ${NEW} people. This can take a minute or two.`} /> : <p className="text-meta text-fg-2">{cost ? `${About(cost(NEW))} to write them. They stay in your groups.` : "They stay in your groups."}</p>}
          {error && <Notice text={error} />}
        </Pad>}
        {data.traffic && <Pad><p className="text-meta text-fg-2">Your real visitor numbers were used.</p></Pad>}
      </>)}
      <Pad className="flex flex-col gap-1.5">
        <label className="font-medium" htmlFor="customers">Who are your customers? <span className="font-normal text-fg-2">Optional</span></label>
        <Field id="customers" label="Who are your customers?" maxLength={300} placeholder="Such as parents in Texas who order for school teams" disabled={looking} value={typed} onChange={setLine} onBlur={say} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); say(); } }} />
        <p className="text-meta text-fg-2">This counts more than what the page says. climbOS remembers it for this project and suggests {many} again.</p>
      </Pad>
    </Card>
  );
}
