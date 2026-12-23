"use client";
// People from a country: ready-made groups for some, and people written on the spot for every other one.
import { useMemo, useRef, useState } from "react";
import type { Persona } from "@climbos/engine";
import { call, refresh, useAct, useData } from "@/lib/call";
import { plural } from "@/lib/format";
import { Button, Card, Notice, Row, Search, Select, Sheet, Tag, Waiting } from "@/ui/kit";
import { useApp } from "./app";

const COUNTS = [10, 20, 30, 50];
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export function WorldSheet({ onClose, onDone }: { onClose: () => void; onDone: (group: string) => void }) {
  const { team } = useApp(), { data, error: failed } = useData("world.list", { team }), [find, setFind] = useState(""), [chosen, setChosen] = useState<{ code: string; name: string } | null>(null), [count, setCount] = useState(20);
  const { busy, error, act } = useAct(), [doing, setDoing] = useState(""), work = useRef<AbortController | null>(null), /* Kept, so saving them again after a failure doesn’t pay for new ones. */ written = useRef<{ code: string; count: number; id: string; people: Persona[] } | null>(null), q = plain(find.trim());
  const has = (name: string) => !q || plain(name).includes(q), ready = useMemo(() => data?.ready.filter((c) => has(c.name)) ?? [], [data, q]), others = useMemo(() => data?.others.filter((c) => has(c.name)) ?? [], [data, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const add = (id: string) => act(async () => { setDoing(id); await call("world.add", { team, id }); refresh("runs.sets", "world.list"); onDone(id); });
  const create = () => act(async () => {
    const c = chosen!, stop = (work.current = new AbortController()); setDoing(c.code);
    if (written.current?.code !== c.code || written.current.count !== count) written.current = { code: c.code, count, id: crypto.randomUUID(), ...(await call("people.write", { team, audience: "", count, country: c.code }, stop.signal)) };
    const { id, people } = written.current;
    await call("people.save", { team, id, name: c.name, about: `${plural(people.length, "person", "people")} living in ${c.name}, planned from its public statistics.`, people });
    refresh("runs.sets", "credits.balance"); onDone(id);
  });
  const close = () => { work.current?.abort(); onClose(); };
  if (chosen) return (
    <Sheet open title={`People from ${chosen.name}`} onClose={close} onSubmit={() => { if (!busy) void create(); }} footer={<><Button disabled={busy} onClick={() => setChosen(null)}>Back</Button><Button kind="primary" icon="sparkles" type="submit" disabled={busy}>{busy ? "Creating…" : `Create ${count} people`}</Button></>}>
      <div className="flex flex-col gap-4">
        <p>Their ages, languages, places and devices follow the country’s public statistics. Claude writes a name, a job, a home and habits for each.</p>
        <Card><Row title="People" note="Uses a little of the team’s credit"><Select label="People" value={count} options={COUNTS} title={(n) => String(n)} onChange={setCount} disabled={busy} className="w-24" /></Row></Card>
        {busy && <Waiting text={`Claude is creating ${count} people. This can take a minute or two.`} />}
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
  return (
    <Sheet open title="People from a country" width="max-w-[560px]" onClose={close} footer={<Button onClick={close}>Close</Button>}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2"><Search value={find} onChange={setFind} placeholder="Find any country" autoFocus /><p className="text-meta text-fg-2">Twelve countries are ready and free to add. For any other, Claude writes the people with the team’s credit.</p></div>
        {error && <Notice text={error} />}
        {failed ? <Notice text={failed.message} /> : !data ? <Waiting text="Loading countries" /> : <>
          {ready.length > 0 && <Card title="Ready to use">
            {ready.map((c) => { const next = c.groups.find((g) => !g.added); return (
              <Row key={c.code} title={c.name} note={next === c.groups[0] ? undefined : next ? "Fifty are in your groups" : undefined}>{next ? <Button size="small" icon="plus" disabled={busy} aria-label={`${next === c.groups[0] ? "Add" : "Add 50 more from"} ${c.name}`} onClick={() => void add(next.id)}>{busy && doing === next.id ? "Adding…" : next === c.groups[0] ? "Add" : "Add 50 more"}</Button> : <Tag text="Added" icon="check" />}</Row>
            ); })}
          </Card>}
          {others.length > 0 && <Card title="Written for you">
            {others.map((c) => <Row key={c.code} title={c.name}><Button size="small" disabled={busy} aria-label={`Create people from ${c.name}`} onClick={() => setChosen(c)}>Create…</Button></Row>)}
          </Card>}
          {!ready.length && !others.length && <p className="text-fg-2">No country called “{find.trim()}”.</p>}
        </>}
      </div>
    </Sheet>
  );
}
