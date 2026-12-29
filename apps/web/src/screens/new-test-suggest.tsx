"use client";
// Suggested audiences in New test: the team's groups that fit what is tested, and one new group described for it.
import { useEffect, useRef, useState } from "react";
import type { Persona, SubjectType } from "@climbos/engine";
import { call, refresh, useAct } from "@/lib/call";
import { About, plural } from "@/lib/format";
import { whoFor } from "@/lib/who-for";
import type { Suggestion } from "@/server/suggest";
import { ChatJob, queueChat } from "./chat-app";
import { Button, Card, Field, Notice, Pad, Row, Tag, Waiting } from "@/ui/kit";
import type { TeamId } from "./app";

/** What is about to be tested, as far as it can be read. */
export type Tested = { host: string; type: SubjectType; url?: string; words?: string };
/** People in the new group: enough for two thirds of all tests, and quick to write. */
const NEW = 25;
type Got = { data?: Suggestion; error?: string; wait?: Promise<void>; /** A chat app was asked: its job. */ job?: string; /** Nobody was asked yet: a chat app answers only when the person asks it. */ idle?: true };
/** Kept while the app is open, so going back and forth between steps never asks twice. */
const kept = new Map<string, Got>();
const keyOf = (team: string, of: Tested) => JSON.stringify([team, of.host, of.type, of.url ?? "", of.words ?? ""]);

/** Asks once for each thing tested, as soon as `on`. With `chat`, only what was kept is fetched by itself, and `ask` hands the rest to that chat app, which costs nothing. */
export function useSuggestion(team: TeamId, of: Tested | null, on: boolean, chat: string | null = null) {
  const key = of && on ? keyOf(team, of) : null, [, draw] = useState(0), got = key ? kept.get(key) : undefined;
  const byChat = (more: { about?: string; again?: boolean }, unasked: boolean) => {
    const had = kept.get(key!)?.data, now: Got = { data: had };
    const work = unasked ? call("people.suggestion", { team, ...of!, ...more }).then((data) => { kept.set(key!, data ? { data } : { idle: true }); }) : queueChat(team, chat!, { kind: "suggest", ...of!, ...more }).then((job) => { kept.set(key!, { data: had, job }); });
    now.wait = work.catch((e: unknown) => { kept.set(key!, { data: had, error: e instanceof Error ? e.message : "climbOS couldn’t suggest anyone just now." }); }).then(() => draw((n) => n + 1));
    kept.set(key!, now); draw((n) => n + 1);
  };
  /** A chat app's job is over: its answer, or why there is none. */
  const done = (job: { status: string; result: string | null; error: string | null; app: string }) => {
    if (!key) return;
    kept.set(key, job.status === "done" && job.result ? { data: JSON.parse(job.result) as Suggestion } : { data: kept.get(key)?.data, ...(job.status === "cancelled" ? { idle: true as const } : { error: job.error ?? `${job.app} couldn’t suggest anyone.` }) });
    draw((n) => n + 1);
  };
  const ask = (more: { about?: string; again?: boolean } = {}, unasked = false) => {
    if (!key || !of) return;
    if (chat) return byChat(more, unasked);
    const now: Got = { data: more.about !== undefined || more.again ? kept.get(key)?.data : undefined };
    now.wait = call("people.suggest", { team, ...of, ...more }).then((data) => { kept.set(key, { data }); refresh("credits.balance"); }, (e: unknown) => { kept.set(key, { data: now.data, error: e instanceof Error ? e.message : "climbOS couldn’t suggest anyone just now." }); }).then(() => draw((n) => n + 1));
    kept.set(key, now); draw((n) => n + 1);
  };
  const first = useRef(ask); first.current = ask;
  useEffect(() => { if (!key) return; const had = kept.get(key); if (!had || (had.idle && !chat)) first.current({}, true); else void had.wait?.then(() => draw((n) => n + 1)); }, [key, chat]);
  return { got, ask, done };
}

export type SuggestProps = {
  team: TeamId; of: Tested; got: Got | undefined; ask: (more: { about?: string; again?: boolean }) => void;
  /** The groups there are, by id, and which are chosen. */ sets: { id: string; name: string; people: unknown[] }[]; chosen: string[]; onChoose: (id: string) => void;
  /** Writes the new group and uses it. */ onMade: (id: string) => void; /** What writing people costs, once known. */ cost: ((count: number) => number) | null;
  /** What the people are called, such as visitors. */ many: string;
  /** The chat app that does this work, and what becomes of its job. */ chat?: string | null; done?: (job: { status: string; result: string | null; error: string | null; app: string }) => void;
};
export function SuggestedAudiences({ team, of, got, ask, sets, chosen, onChoose, onMade, cost, many, chat = null, done }: SuggestProps) {
  const asked = whoFor(of.type), data = got?.data, said = data?.about ?? "", [line, setLine] = useState<string | null>(null), typed = line ?? said, { busy, error, act } = useAct(), looking = Boolean(got?.wait);
  // Written once: a save that fails is tried again with the same people, and nobody pays twice.
  const written = useRef<{ who: string; id: string; people: Persona[] } | null>(null), work = useRef<AbortController | null>(null);
  useEffect(() => () => work.current?.abort(), []);
  const say = () => { if (typed.trim() !== said && !looking) { ask({ about: typed.trim() }); setLine(null); } };
  const fresh = data && !("unread" in data) ? data.fresh : null, made = fresh?.made && sets.find((s) => s.id === fresh.made);
  const [writing, setWriting] = useState<string | null>(null);
  /** The group is there: whoever wrote it. */
  const wrote = async (id: string, f: NonNullable<typeof fresh>) => {
    await call("people.suggested", { team, host: of.host, type: of.type, id }).catch(() => undefined);
    kept.set(keyOf(team, of), { data: { ...(data as Exclude<Suggestion, { unread: true }>), fresh: { ...f, made: id } } });
    refresh("runs.sets", "credits.balance"); onMade(id);
  };
  const line200 = (who: string) => (who.length <= 200 ? who : `${who.slice(0, 199).replace(/\s+\S*$/, "")}…`);
  const write = () => act(async () => {
    if (chat) return void setWriting(await queueChat(team, chat, { kind: "visitors", audience: fresh!.who, count: NEW, name: fresh!.name, about: line200(fresh!.who), ...(of.type === "website" ? {} : { type: of.type }) }));
    const f = fresh!, stop = (work.current = new AbortController());
    if (written.current?.who !== f.who) written.current = { who: f.who, id: crypto.randomUUID(), people: (await call("people.write", { team, audience: f.who, count: NEW, ...(of.type === "website" ? {} : { type: of.type }) }, stop.signal)).people };
    const { id, people } = written.current;
    await call("people.save", { team, id, name: f.name, about: line200(f.who), people });
    await wrote(id, f);
  });
  const groupRow = (id: string, why: string) => {
    const g = sets.find((s) => s.id === id), on = chosen.includes(id), times = data && !("unread" in data) ? data.tested[id] : undefined;
    return g && <Row key={id} title={g.name} note={why}>
      <span className="shrink-0 text-meta tabular-nums text-fg-2">{plural(g.people.length, "person", "people")}{times ? ", tested before" : ""}</span>
      <Button size="small" icon={on ? "check" : "plus"} aria-pressed={on} aria-label={`${on ? "Chosen" : "Use"}: ${g.name}`} onClick={() => onChoose(id)}>{on ? "Chosen" : "Use"}</Button>
    </Row>;
  };
  return (
    <Card title="Suggested for this test" note={data && !("unread" in data) ? `Read as: ${data.offers}${data.traffic ? " Your real visitor numbers were used too." : ""}` : undefined} action={data && !looking && <Button size="small" kind="ghost" icon="rotate-left" onClick={() => ask({ again: true })}>Suggest again</Button>}>
      {looking && <Pad><Waiting now text={data ? "Looking for better matches" : of.type === "website" ? "Reading the website to see who it is for" : "Working out who it is for"} /></Pad>}
      {!looking && chat && got?.job && <Pad><ChatJob uuid={got.job} done={(j) => done?.(j)} /></Pad>}
      {!looking && chat && got?.idle && <Pad className="flex flex-wrap items-center justify-between gap-3"><p className="min-w-0 flex-1 basis-60 text-fg-2">{chat} can say who fits, on your own plan. No credits are used.</p><Button size="small" onClick={() => ask({})}>Ask {chat}</Button></Pad>}
      {!looking && got?.error && <Pad><Notice tone="amber" text={got.error}><Button size="small" onClick={() => ask({})}>Try again</Button></Notice></Pad>}
      {!looking && data && ("unread" in data ? <Pad><p className="text-fg-2">climbOS couldn’t read it. Say {asked.said} below, and it can still suggest people.</p></Pad> : <>
        {data.picks.map((p) => groupRow(p.id, p.why))}
        {fresh && (made ? groupRow(made.id, fresh.why) : <div><Row title={<span className="flex items-center gap-2">{fresh.name}<Tag text="New" tone="green" /></span>} note={fresh.why}>
          <Button size="small" icon="sparkles" disabled={busy || writing !== null || (!cost && !chat)} onClick={() => void write()}>{busy ? "Writing…" : `Write ${NEW} people`}</Button>
        </Row>
        <Pad className="flex flex-col gap-2 !pt-0">
          <p className="text-fg-2">{fresh.who}</p>
          {writing ? <ChatJob uuid={writing} done={(j) => { setWriting(null); const id = j.status === "done" ? (JSON.parse(j.result ?? "{}") as { set?: string }).set : undefined; if (id) void wrote(id, fresh); }} />
            : chat ? <p className="text-meta text-fg-2">{chat} writes them on your own plan. They stay in your groups.</p>
            : busy ? <Waiting text={`Claude is writing ${NEW} people. This can take a minute or two.`} /> : <p className="text-meta text-fg-2">{cost ? `${About(cost(NEW))} to write them. They stay in your groups.` : "They stay in your groups."}</p>}
          {error && <Notice text={error} />}
        </Pad></div>)}
      </>)}
      <Pad className="flex flex-col gap-1.5">
        <label className="font-medium" htmlFor="customers">{asked.question} <span className="font-normal text-fg-2">Optional</span></label>
        <Field id="customers" label={asked.question} maxLength={300} placeholder={asked.example} disabled={looking} value={typed} onChange={setLine} onBlur={say} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); say(); } }} />
        <p className="text-meta text-fg-2">This counts more than what climbOS makes of it alone. climbOS remembers it for this project and suggests {many} again.</p>
      </Pad>
    </Card>
  );
}
