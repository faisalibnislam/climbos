"use client";
// "From your traffic" on the People page: a CSV from an analytics tool, or typed percentages, and a group whose countries and devices match.
// The file is read in this browser and never sent. A group keeps shares by country and device, and nothing else.
import { useMemo, useReducer, useRef, useState } from "react";
import { cut } from "@climbos/cloud/cut";
import { conditions, countryCode, countryCodes, countryName, decodeText, fitOf, groupLine, inCountry, matchPeople, MOST_LINES, MOST_NAMED, mostlyReturning, onDevices, percent, phoneShare, readTables, REST, shapeAudience, trafficShape, typedShape, unknownShare, type Persona, type Shape, type Table } from "@climbos/engine";
import type { Costs } from "@/lib/more-cost";
import { call, refresh, useAct, useData } from "@/lib/call";
import { about as said, plural } from "@/lib/format";
import { FileDrop, type DropFile } from "@/ui/file-drop";
import { Button, Field, Icon, IconButton, Notice, NumberField, Select, Sheet, TextArea, Waiting } from "@/ui/kit";
import { useApp, type Set, type TeamId } from "./app";
import { ChatJob, queueChat, useChatChoice } from "./chat-app";
import { emptyFile } from "@/lib/empty-file";

/** The most files at once, and the most bytes in one. */
export const MOST_FILES = 3, MOST_SIZE = 2 * 1024 * 1024;
/** From this share on, names climbOS doesn’t know get a warning. */
const MUCH = 0.2;
const FEWEST = 5, MOST = 50, MOST_ABOUT = 1400;
type TrafficFile = DropFile & { tables?: Table[] };

/** What one table of a file held, in one line. */
export function foundIn(t: Table): string {
  const names = new Set(t.rows.map(([name]) => (t.kind === "country" ? countryCode(name) ?? name : name.toLowerCase()))).size, total = t.rows.reduce((s, [, n]) => s + n, 0);
  const what = { country: `Countries: ${names}`, device: `Devices: ${names}`, returning: "New and returning visitors" }[t.kind];
  return `${what}, ${t.counted ? `from ${Math.round(total).toLocaleString("en-US")} ${t.counted}` : "as percentages"}${t.cut ? `. Only the first ${MOST_LINES.toLocaleString("en-US")} lines were read.` : ""}`;
}

/** The files of one sheet. Each is read as it is added; only its tables stay. */
export function trafficFiles(changed: () => void) {
  let list: TrafficFile[] = [];
  const set = (next: TrafficFile[]) => { list = next; changed(); };
  return {
    files: () => list,
    tables: () => list.flatMap((f) => f.tables ?? []),
    remove: (key: string) => set(list.filter((f) => f.key !== key)),
    async add(files: File[]) {
      let count = list.filter((f) => !f.error).length;
      const added = files.map((file) => {
        const error = file.size > MOST_SIZE ? "This file is over 2 MB. Export a summary by country or by device instead." : count >= MOST_FILES ? `Add at most ${MOST_FILES} files.` : emptyFile(file) ?? undefined;
        if (!error) count++;
        return { file, row: { key: crypto.randomUUID(), name: file.name, mime: "text/csv", size: file.size, progress: 0, done: false, ...(error ? { error } : { looking: true }) } as TrafficFile };
      });
      set([...list, ...added.map((a) => a.row)]);
      await Promise.all(added.map(async ({ file, row }) => {
        if (row.error) return;
        const read = await file.arrayBuffer().then((b) => readTables(decodeText(new Uint8Array(b))), () => ({ error: "This file couldn’t be opened. Export it again." }));
        set(list.map((f) => (f.key !== row.key ? f : { ...f, looking: undefined, progress: 1, ...("error" in read ? { error: read.error } : { done: true, note: read.map(foundIn).join(". "), tables: read }) })));
      }));
    },
  };
}

/** What a person typed, as typed. An empty box isn't known. */
export type Typed = { rows: { code: string; percent: string }[]; devices: [string, string, string]; returning: string };
export const typedNothing = (): Typed => ({ rows: [], devices: ["", "", ""], returning: "" });
const number = (s: string) => (s.trim() ? Number(s.replace("%", "").replace(",", ".")) : 0);

/** The shares from the files, with typed numbers for what no file has. */
export function shapeNow(tables: Table[], typed: Typed, today: string): Shape | { error: string } {
  const has = (kind: Table["kind"]) => tables.some((t) => t.kind === kind);
  const rows = has("country") ? [] : typed.rows.map((r) => ({ code: r.code, percent: number(r.percent) })), blank = has("device") || typed.devices.every((d) => !d.trim());
  const devices = (blank ? [0, 0, 0] : typed.devices.map(number)) as [number, number, number], returning = has("returning") || !typed.returning.trim() ? null : number(typed.returning);
  if (!has("country") && !has("device") && !rows.length && blank) return { error: "Add countries or devices." };
  if (!tables.length) return typedShape(rows, devices, returning, today);
  // Typed numbers follow the same rules beside a file, so they are checked on their own first.
  const check = typedShape(rows.length || !blank ? rows : [{ code: REST, percent: 100 }], devices, returning, today);
  if ("error" in check) return check;
  const table = (kind: Table["kind"], shares: [string, number][]): Table[] => (shares.length ? [{ kind, rows: shares, counted: "" }] : []);
  return trafficShape([...tables, ...table("country", rows.map((r) => [r.code, r.percent])), ...table("device", blank ? [] : [["desktop", devices[0]], ["phone", devices[1]], ["tablet", devices[2]]]),
    ...table("returning", returning === null ? [] : [["returning", returning], ["new", 100 - returning]])], today);
}

type Group = { id: string; name: string; about: string; shape: Shape };
export const saveMatched = (team: TeamId, g: Group & { people: Persona[] }) =>
  call("people.save", { team, id: g.id, name: g.name.trim(), about: cut(g.about.trim(), 200), people: g.people, basedOn: groupLine(g.people, g.shape), traffic: JSON.stringify(g.shape) });
/** Has Claude write people for this traffic, then saves them and returns them. `kept` holds what was paid for, so trying again after a failed save doesn't pay again. */
export async function writeMatched(team: TeamId, g: Group & { count: number }, kept: { current: { of: string; people: Persona[] } | null }) {
  const audience = shapeAudience(g.shape, g.about, g.count), of = JSON.stringify([audience, g.count]);
  if (kept.current?.of !== of) kept.current = { of, people: (await call("people.write", { team, audience, count: g.count })).people };
  const people = onDevices(kept.current.people, g.shape);
  await saveMatched(team, { ...g, people });
  return people;
}
export type Late = { tone: "sage" | "red"; text: string };
const savedIn = (count: number, name: string, asked = count) => `${count < asked ? `${count} of the ${asked} people you asked for are` : plural(count, "person is", "people are")} saved in “${name.trim()}”.`;
/** Waits for people being written. Closing the sheet doesn't stop it, since they are paid for: the page then gets a notice in place of the sheet. */
export async function writeLate(work: Promise<Persona[]>, name: string, closed: { current: boolean }, show: (people: Persona[]) => void, tell: (n: Late) => void) {
  try { const people = await work; if (closed.current) tell({ tone: "sage", text: savedIn(people.length, name) }); else show(people); }
  catch (e) { if (!closed.current) throw e; tell({ tone: "red", text: `The people for “${name.trim()}” couldn’t be written or saved.` }); }
}
/** What writing this many people takes, where 1 is 100 credits. */
const writingCost = (c: Costs, count: number) => c.traffic.base + count * c.traffic.each;

const KINDS = ["Computer", "Phone", "Tablet"] as const;
function Percent({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return <span className="flex shrink-0 items-center gap-1.5"><Field label={label} inputMode="decimal" maxLength={6} placeholder="0" value={value} onChange={onChange} className="!w-18 text-right tabular-nums" /><span className="text-fg-2">%</span></span>;
}
const Part = ({ title, known, children }: { title: string; /** A file has it. */ known: boolean; children: React.ReactNode }) => (
  <div className="flex flex-col gap-2"><span className="font-medium">{title}</span>{known ? <p className="text-meta text-fg-2">From your file</p> : children}</div>
);

/** Step 1: files, or numbers typed by hand. */
export function NumbersStep({ files, tables, onAdd, onRemove, typed, onType }: { files: DropFile[]; tables: Table[]; onAdd: (files: File[]) => void; onRemove: (key: string) => void; typed: Typed; onType: (t: Typed) => void }) {
  const codes = useMemo(() => [...countryCodes(), REST], []), has = (kind: Table["kind"]) => tables.some((t) => t.kind === kind);
  const row = (at: number, part: Partial<Typed["rows"][number]>) => onType({ ...typed, rows: typed.rows.map((r, i) => (i === at ? { ...r, ...part } : r)) });
  const next = ["US", "GB", "IN", "DE", "CA", "AU", "FR", "BR", "ES"].find((c) => !typed.rows.some((r) => r.code === c))!;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <FileDrop label="Files from your analytics" files={files} accept={[".csv", "text/csv"]} limits={`CSV, up to ${MOST_FILES} files of 2 MB each`} onAdd={onAdd} onRemove={onRemove} />
        <p className="text-meta text-fg-2">The file is read here in your browser and never uploaded. climbOS keeps percentages only.</p>
        <p className="text-meta text-fg-2">Export a table by country or by device from your analytics as CSV, in English. In Google Analytics: a report under User attributes or Tech, then Share, Download file.</p>
        {tables.filter((t) => unknownShare(t) >= MUCH).map((t, i) => <Notice key={i} tone="amber" text={`${percent(unknownShare(t))} of your ${{ country: "countries", device: "devices", returning: "new and returning visitors" }[t.kind]} file is in names climbOS doesn’t know. An export in English works best.`} />)}
      </div>
      <p className="text-fg-2">Without a file, type the shares you know. They are scaled to add up to 100%.</p>
      <Part title="Countries" known={has("country")}>
        {typed.rows.map((r, i) => (
          <div key={i} className="flex items-center gap-2">
            <Select label={`Country ${i + 1}`} value={r.code} options={codes.filter((c) => c === r.code || !typed.rows.some((o) => o.code === c))} title={countryName} onChange={(code) => row(i, { code })} className="min-w-0 flex-1" />
            <Percent label={`Share of ${countryName(r.code)}`} value={r.percent} onChange={(v) => row(i, { percent: v })} />
            <IconButton name="xmark" kind="ghost" title={`Remove ${countryName(r.code)}`} onClick={() => onType({ ...typed, rows: typed.rows.filter((_, at) => at !== i) })} />
          </div>
        ))}
        {typed.rows.length < MOST_NAMED && <Button icon="plus" className="self-start" onClick={() => onType({ ...typed, rows: [...typed.rows, { code: next, percent: "" }] })}>Add a country</Button>}
      </Part>
      <Part title="Devices" known={has("device")}>
        <div className="flex flex-wrap gap-x-6 gap-y-2">{KINDS.map((k, i) => <div key={k} className="flex items-center gap-2">{k}<Percent label={`Share on ${k.toLowerCase()}`} value={typed.devices[i]!} onChange={(v) => onType({ ...typed, devices: typed.devices.map((d, at) => (at === i ? v : d)) as Typed["devices"] })} /></div>)}</div>
      </Part>
      <Part title="Returning visitors" known={has("returning")}>
        <div className="flex items-center justify-between gap-3"><span className="text-fg-2">How many have been before, if you know</span><Percent label="Share of returning visitors" value={typed.returning} onChange={(returning) => onType({ ...typed, returning })} /></div>
      </Part>
    </div>
  );
}

function Shares({ title, parts }: { title: string; parts: { name: string; share: number }[] }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-1.5">
      <h3 className="font-medium">{title}</h3>
      <ul className="flex flex-col gap-2">
        {parts.map((p) => (
          <li key={p.name} className="flex flex-col gap-1 text-meta">
            <span className="flex items-baseline justify-between gap-3"><span className="min-w-0 break-words">{p.name}</span><span className="shrink-0 font-sans tabular-nums text-fg-2">{percent(p.share)}</span></span>
            <span className="h-1.5 rounded-full bg-line"><span className="block h-full rounded-full bg-leaf" style={{ width: `${Math.round(p.share * 100)}%` }} /></span>
          </li>
        ))}
      </ul>
    </section>
  );
}
/** The same rows for the traffic and for a group: its countries, everyone else, and devices when they are known. */
function sharesOf(shape: Shape, people?: Persona[]): { name: string; share: number }[] {
  const named = shape.countries.filter(([c]) => c !== REST), phones = phoneShare(shape), part = (n: number) => (people!.length ? n / people!.length : 0);
  const homes = people?.map((p) => countryCode(p.country)), lives = (code: string) => part(homes!.filter((h) => h === code).length), others = people ? part(homes!.filter((h) => !named.some(([c]) => c === h)).length) : shape.countries.find(([c]) => c === REST)?.[1] ?? 0;
  const onPhones = people ? part(people.filter((p) => p.device === "phone").length) : phones;
  return [...named.map(([c, s]) => ({ name: countryName(c), share: people ? lives(c) : s })), ...(named.length || others ? [{ name: countryName(REST), share: others }] : []),
    ...(phones === null ? [] : [{ name: "On computers", share: 1 - onPhones! }, { name: "On phones", share: onPhones! }])];
}

const Columns = ({ shape, people }: { shape: Shape; people: Persona[] }) => (
  <div className="grid gap-x-6 gap-y-4 rounded-card border border-line-2 p-4 sm:grid-cols-2"><Shares title="Your traffic" parts={sharesOf(shape)} /><Shares title="This group" parts={sharesOf(shape, people)} /></div>
);
/** A line for every country with fewer people than its places, and for those nobody lives in. */
function Gaps({ shape, people, written, children }: { shape: Shape; people: Persona[]; written?: boolean; children?: React.ReactNode }) {
  const lines = fitOf(people, shape).flatMap((f) => (f.code !== REST && !f.got ? [`Nobody in this group lives in ${inCountry(f.code)} (${percent(f.share)} of your traffic).`]
    : f.got < f.places ? [`${f.got} of ${plural(f.places, "place")} for ${inCountry(f.code)} ${written ? `${f.places === 1 ? "was" : "were"} filled.` : "could be filled from this group."}`] : []));
  return lines.length || children ? <div className="flex flex-col gap-1 text-meta text-fg-2">{lines.map((l) => <p key={l}>{l}</p>)}{children}</div> : null;
}

/** Step 2: where the people come from, and how close they get. */
export function GroupStep({ sets, from, onFrom, shape, count, onCount, name, onName, about, onAbout, cost, onWrite, chat, picker, job, going, busy, error }: {
  sets: Set[]; from: string; onFrom: (id: string) => void; shape: Shape; count: number; onCount: (n: number) => void; name: string; onName: (v: string) => void; about: string; onAbout: (v: string) => void;
  /** What writing takes on credit, in words. Null until known. */ cost: string | null; onWrite: () => void; /** The chat app chosen to write. */ chat: string | null; /** The "Done by" choice, for those who have it. */ picker: React.ReactNode; /** The chat app's progress. */ job: React.ReactNode;
  /** Something is under way, here or in the chat app. */ going: boolean; /** What is happening here. */ busy: string | null; error: string | null;
}) {
  const set = sets.find((s) => s.id === from) ?? sets[0], people = useMemo(() => matchPeople(set?.people ?? [], shape, count), [set, shape, count]);
  const moved = people.filter((p) => set!.people.find((o) => o.id === p.id)!.device !== p.device).length, price = chat ? `$0, on your ${chat} plan` : cost;
  return (
    <div className="flex flex-col gap-5">
      <label className="flex flex-col gap-1.5"><span className="font-medium">Name</span><Field label="Group name" value={name} maxLength={60} disabled={going} onChange={onName} /></label>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-3">Pick people from<Select label="Pick people from" disabled={going} value={set?.id ?? ""} options={sets.map((s) => s.id)} title={(id) => sets.find((s) => s.id === id)?.name ?? ""} onChange={onFrom} /></div>
        <div className="flex items-center justify-between gap-3">Number of people<NumberField label="Number of people" min={FEWEST} max={MOST} value={count} onChange={(n) => { if (!going) onCount(Math.round(n)); }} /></div>
        {set && set.people.length < count && <p className="text-meta text-fg-2">{set.name} has {plural(set.people.length, "person", "people")}, so this group gets {set.people.length}.</p>}
      </div>
      <Columns shape={shape} people={people} />
      <Gaps shape={shape} people={people}>{moved > 0 && <p>{plural(moved, "person changes", "people change")} device here to fit. {set!.name} stays as it is.</p>}</Gaps>
      <div className="flex flex-col gap-2 border-t border-line pt-4">
        <span className="font-medium">Or have new people written</span>
        <TextArea label="Who they are" rows={2} maxLength={MOST_ABOUT} disabled={going} placeholder="Optional: who your visitors are, such as café owners who do their own bookkeeping" value={about} onChange={onAbout} />
        {picker && !going && <div className="flex items-center justify-between gap-3">Done by{picker}</div>}
        <div className="flex flex-wrap items-center justify-between gap-3"><span className="text-meta text-fg-2">Estimate for {plural(count, "person", "people")}: <span className="tabular-nums">{price ?? "…"}</span></span><Button icon="sparkles" disabled={going || !price || !name.trim()} onClick={onWrite}>{chat ? `Hand to ${chat}` : "Write people to match"}</Button></div>
        {job}
      </div>
      {error && <Notice text={error} />}
      {busy !== null && <Waiting now text={busy} />}
    </div>
  );
}

/** Step 3, after writing: who came back, beside the traffic they were asked to match. */
export function WrittenStep({ people, shape, name, asked }: { /** Null until the saved group is here. */ people: Persona[] | null; shape: Shape; name: string; asked: number }) {
  if (!people) return <Waiting now text="Loading the group" />;
  return <div className="flex flex-col gap-4"><Notice tone="sage" text={savedIn(people.length, name, asked)} /><Columns shape={shape} people={people} /><Gaps shape={shape} people={people} written /></div>;
}

const today = () => { const d = new Date(), two = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };

export function TrafficSheet({ sets, from, onClose, onDone, onLate }: { sets: Set[]; /** The group on screen. */ from: string; /** How writing ended after the sheet was closed. */ onLate: (n: Late) => void; onClose: () => void; onDone: (id: string) => void }) {
  const { team } = useApp(), { data: t } = useData("teams.get", { team }), pools = useMemo(() => sets.filter((s) => s.people.length > 0), [sets]);
  const [, redraw] = useReducer((n: number) => n + 1, 0), [files] = useState(() => trafficFiles(redraw)), [typed, setTyped] = useState(typedNothing), [shape, setShape] = useState<Shape | null>(null), [wrong, setWrong] = useState<string | null>(null);
  const [pool, setPool] = useState(pools.some((s) => s.id === from) ? from : pools[0]?.id ?? ""), [count, setCount] = useState(20), [name, setName] = useState("My traffic"), [about, setAbout] = useState(""), [step, setStep] = useState("");
  const { busy, error, setError, act } = useAct(), closed = useRef(false), kept = useRef<{ of: string; people: Persona[] } | null>(null), [id] = useState(() => crypto.randomUUID());
  const { chat, picker } = useChatChoice(), [job, setJob] = useState<{ uuid: string; over: boolean } | null>(null), [made, setMade] = useState<{ id: string; people: Persona[] | null } | null>(null);
  const set = pools.find((s) => s.id === pool), reading = files.files().some((f) => f.looking), handed = job !== null && !job.over, going = busy || handed;
  const next = () => { const s = shapeNow(files.tables(), typed, today()); if ("error" in s) setWrong(s.error); else { setWrong(null); setShape(s); } };
  const save = () => act(async () => { if (!set || !shape) return; setStep("Saving the group"); await saveMatched(team, { id, name, about: "", shape, people: matchPeople(set.people, shape, count) }); refresh("runs.sets"); onDone(id); });
  const write = () => act(async () => {
    if (!shape) return;
    if (chat) {
      setStep(`Handing it to ${chat}`);
      const uuid = await queueChat(team, chat, { kind: "visitors", audience: shapeAudience(shape, about, count), count, name: name.trim(), about: about.trim(), traffic: JSON.stringify(shape) });
      return setJob({ uuid, over: false });
    }
    setStep(`Claude is creating ${plural(count, "person", "people")}. This can take a minute. It goes on if you close this.`);
    const work = writeMatched(team, { id, name, about, shape, count }, kept).finally(() => refresh("runs.sets", "credits.balance"));
    await writeLate(work, name, closed, (people) => setMade({ id, people }), onLate);
  });
  const close = () => { closed.current = true; if (made) onDone(made.id); else onClose(); };
  const cost = t ? said(writingCost(t.costs, count)) : null;
  const progress = job && <ChatJob key={job.uuid} uuid={job.uuid} done={(j) => {
    const into = j.status === "done" ? (JSON.parse(j.result ?? "{}") as { set?: string }).set : undefined;
    setJob({ uuid: job.uuid, over: true });
    if (into) { refresh("runs.sets"); setMade({ id: into, people: null }); }
  }} />;
  return (
    <Sheet open title={made ? "The people written" : shape ? "The group" : "Your numbers"} width="max-w-[640px]" onClose={close} onSubmit={() => { if (made) return close(); if (going || reading) return; if (!shape) next(); else if (set && name.trim()) void save(); }}
      footer={made ? <Button kind="primary" type="submit">Done</Button> : shape ? <><Button disabled={going} onClick={() => { setShape(null); setError(null); }}>Back</Button><Button kind="primary" type="submit" disabled={going || !set || !name.trim()}>Save this group</Button></>
        : <><Button onClick={close}>Cancel</Button><Button kind="primary" type="submit" disabled={reading}>Next</Button></>}>
      {made && shape ? <WrittenStep people={made.people ?? sets.find((s) => s.id === made.id)?.people ?? null} shape={shape} name={name} asked={count} />
        : shape ? <GroupStep sets={pools} from={pool} onFrom={setPool} shape={shape} count={count} onCount={setCount} name={name} onName={setName} about={about} onAbout={setAbout} cost={cost} onWrite={() => void write()} chat={chat} picker={picker} job={progress} going={going} busy={busy ? step : null} error={error} />
        : <div className="flex flex-col gap-4"><NumbersStep files={files.files()} tables={files.tables()} onAdd={(f) => void files.add(f)} onRemove={files.remove} typed={typed} onType={setTyped} />{wrong && <Notice text={wrong} />}</div>}
    </Sheet>
  );
}

/** For a group matched to traffic that mostly comes back: the condition that plays a second visit. */
export function ComeBack({ traffic }: { traffic?: string }) {
  if (!mostlyReturning(traffic)) return null;
  return <p className="flex items-start gap-1.5 text-meta text-fg-2"><Icon name="rotate-left" size={12} className="mt-0.5 shrink-0 text-fg-3" /><span>Most of your visitors have been before. Choose {conditions.returning.title} under Trial conditions when you test a website.</span></p>;
}
