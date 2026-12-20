"use client";
import { TestTabs } from "./tests";
import { useSearchParams } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { spread, chooseFace, faceOf, faceUrl, lookOf, about as summary, ids, title, type Device, type English, type Income, type Need, type Persona, type Trait } from "@climbos/engine";
import { call, refresh, useAct } from "@/lib/call";
import { initials, plural } from "@/lib/format";
import { Button, Card, Confirm, cx, Empty, Field, Icon, Menu, Notice, NumberField, Pad, PageHeader, Row, Search, Select, Sheet, Slider, TextArea, Tip, Waiting } from "@/ui/kit";
import { EVERYDAY, useApp, type Set } from "./app";
import { isBuiltIn, useSets } from "./sets";

/** A visitor's picture, made by AI. It only ever stands beside the name. Initials show when it can't load. */
export function Badge({ person, size = 32 }: { person: Persona; size?: number }) {
  const src = faceUrl(faceOf(person), size > 64 ? 512 : 128), [broken, setBroken] = useState("");
  return (
    <span aria-hidden className="grid shrink-0 place-items-center overflow-hidden rounded-full bg-lime-soft font-medium text-sage" style={{ width: size, height: size, fontSize: size * 0.38 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {broken === src ? initials(person.name) : <img src={src} alt="" width={size} height={size} loading="lazy" decoding="async" draggable={false} onError={() => setBroken(src)} className="size-full object-cover" />}
    </span>
  );
}
const blank = (): Persona => ({
  id: crypto.randomUUID(), name: "", age: 35, gender: "Woman", country: "United States", language: "English", english: "native", occupation: "", income: "middle", temperament: "", device: "desktop", need: "none",
  techSkill: 50, patience: 50, priceSensitivity: 50, trustThreshold: 50, curiosity: 50, attention: 50, riskTolerance: 50, impulsiveness: 50, reading: 50, frustrationTolerance: 50,
});

export function Visitors() {
  const { team } = useApp(), { sets, loaded } = useSets(), asked = useSearchParams().get("set");
  const [chosen, setChosen] = useState(asked ?? EVERYDAY), [find, setFind] = useState(""), [editing, setEditing] = useState<Persona | null>(null), [writing, setWriting] = useState(false), [asks, setAsks] = useState<"reset" | "delete" | null>(null);
  const { error, act } = useAct(), set = sets.find((s) => s.id === chosen) ?? sets[0]!;
  const shown = useMemo(() => { const q = find.trim().toLowerCase(); return set.people.filter((p) => !q || `${p.name} ${summary(p)} ${p.language} ${title("need", p.need)} ${title("device", p.device)}`.toLowerCase().includes(q)); }, [set, find]);
  const save = (s: Set, people: Persona[] | null) => act(async () => { await call("people.save", { team, id: s.id, name: s.name, people }); refresh("runs.sets"); });
  const put = (p: Persona) => save(set, set.people.some((x) => x.id === p.id) ? set.people.map((x) => (x.id === p.id ? p : x)) : [...set.people, p]);
  return (
    <>
      <PageHeader tabs={<TestTabs />} title="Visitors" subtitle={`${plural(set.people.length, "person", "people")} who can visit your website`}>
        <Button icon="sparkles" onClick={() => setWriting(true)}>Write visitors</Button>
        {set.people.length >= 50 ? <Tip text="A set holds up to 50 people. Delete one first."><span tabIndex={0}><Button kind="primary" icon="plus" disabled>Add visitor</Button></span></Tip> : <Button kind="primary" icon="plus" disabled={!loaded} onClick={() => setEditing(blank())}>Add visitor</Button>}
      </PageHeader>
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-gutter py-3">
        <Select label="Set of visitors" value={set.id} options={sets.map((s) => s.id)} title={(id) => sets.find((s) => s.id === id)?.name ?? ""} onChange={setChosen} className="w-60" />
        {isBuiltIn(set.id) ? <Button kind="ghost" onClick={() => setAsks("reset")}>Restore original fifty…</Button> : <Button kind="ghost" onClick={() => setAsks("delete")}>Delete set…</Button>}
        <Search value={find} onChange={setFind} placeholder="Search visitors" className="w-full sm:ml-auto sm:w-55" />
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto px-gutter pb-gutter pt-1">
        {error && <div className="pb-3"><Notice text={error} /></div>}
        {!shown.length && <Empty icon="magnifying-glass" title={`No visitor matches “${find}”`}><Button onClick={() => setFind("")}>Clear search</Button></Empty>}
        {!find.trim() && set.people.length > 1 && <Differences people={set.people} />}
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
          {shown.map((p) => (
            <li key={p.id} className="relative flex">
              <button type="button" onClick={() => setEditing(p)} className="flex w-full flex-col gap-2.5 rounded-card border border-line-2 bg-surface p-4 text-left hover:border-line-3 hover:bg-surface-2">
                <span className="flex w-full items-center gap-2.5 pr-6"><Badge person={p} size={44} /><span className="min-w-0"><span className="block truncate font-semibold">{p.name}</span><span className="block truncate text-meta text-fg-2">{summary(p)}</span></span></span>
                <span className="line-clamp-3 min-h-[57px] text-fg-2">{p.temperament}</span>
                <span className="flex gap-3 text-meta text-fg-2"><span className="flex items-center gap-1.5"><Icon name={p.device === "desktop" ? "laptop" : "mobile"} size={12} />{title("device", p.device)}</span>{p.need !== "none" && <span className="flex items-center gap-1.5 truncate"><Icon name="universal-access" size={12} />{title("need", p.need)}</span>}</span>
              </button>
              <div className="absolute right-2.5 top-3.5"><Menu trigger={<button type="button" aria-label={`More for ${p.name}`} className="grid size-7 place-items-center rounded-chip text-fg-3 hover:bg-hover hover:text-fg"><Icon name="ellipsis" size={14} /></button>} items={[{ title: "Edit…", onClick: () => setEditing(p) }, { title: "Delete", danger: true, disabled: set.people.length < 2 || !loaded, onClick: () => void save(set, set.people.filter((x) => x.id !== p.id)) }]} /></div>
            </li>
          ))}
        </ul>
      </div>
      {editing && <Editor person={editing} others={set.people.filter((p) => p.id !== editing.id).flatMap((p) => p.face ?? [])} isNew={!set.people.some((p) => p.id === editing.id)} onClose={() => setEditing(null)} onSave={async (p) => { if (await put(p)) setEditing(null); }} />}
      {writing && <Write onClose={() => setWriting(false)} onDone={(id) => { setWriting(false); setChosen(id); }} />}
      <Confirm open={asks === "reset"} title="Restore the original fifty visitors?" text="Your changes to this set are lost for the whole team. Reports keep the visitors they were made with." actions={[{ title: "Restore", danger: true, onClick: () => void save(set, null) }]} onClose={() => setAsks(null)} />
      <Confirm open={asks === "delete"} title={`Delete “${set.name}”?`} text="The whole team loses this set. Reports keep the visitors they were made with." actions={[{ title: "Delete", danger: true, onClick: () => { setChosen(EVERYDAY); void save(set, null); } }]} onClose={() => setAsks(null)} />
    </>
  );
}

const traits: [Trait, string, string, string][] = [
  ["techSkill", "Technology", "Struggles", "Expert"], ["patience", "Patience", "Leaves fast", "Persists"], ["attention", "Attention", "Skims", "Notices"], ["reading", "Reading", "Avoids it", "Reads all"], ["curiosity", "Curiosity", "Stays put", "Explores"],
  ["trustThreshold", "Trust", "Trusting", "Wary"], ["priceSensitivity", "Price", "Relaxed", "Counts cents"], ["riskTolerance", "Risk", "Careful", "Bold"], ["impulsiveness", "Impulse", "Thinks first", "Acts first"], ["frustrationTolerance", "Frustration", "Quick", "Calm"],
];
/** One dot for each person on each trait, and which parts of the range nobody is in. */
function Differences({ people }: { people: Persona[] }) {
  const { traits: rows, tied } = useMemo(() => spread(people), [people]), name = (t: Trait) => traits.find(([k]) => k === t)!, gaps = rows.filter((r) => r.missing.length);
  const end = { low: "low end", middle: "middle", high: "high end" } as const, list = new Intl.ListFormat("en");
  const words = gaps.length ? `Nobody is at the ${list.format(gaps[0]!.missing.map((m) => end[m]))} of ${name(gaps[0]!.trait)[1].toLowerCase()}${gaps.length > 1 ? `, and ${gaps.length - 1} more ${gaps.length === 2 ? "trait has" : "traits have"} a gap` : ""}.` : "Every trait has people at the low end, in the middle and at the high end.";
  return (
    <details className="group mb-4 rounded-card border border-line-2">
      <summary className="flex cursor-pointer list-none items-center gap-2.5 p-4 [&::-webkit-details-marker]:hidden"><Icon name="chevron-right" size={11} className="text-fg-3 group-open:rotate-90" /><span className="font-semibold">How they differ</span><span className="min-w-0 text-fg-2">{words}</span></summary>
      <div className="grid gap-x-10 gap-y-3 border-t border-line p-4 lg:grid-cols-2">
        {rows.map((r) => { const [, label, low, high] = name(r.trait); return (
          <div key={r.trait} className="grid grid-cols-[6rem_1fr] items-center gap-3">
            <span className="text-right">{label}</span>
            <div><div role="img" aria-label={`${label}: ${r.values.length} people from ${Math.min(...r.values)} to ${Math.max(...r.values)} of 100`} className="relative h-5 rounded-control bg-surface-2">{r.values.map((v, i) => <span key={i} className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-leaf/60" style={{ left: `${3 + v * 0.94}%` }} />)}</div>
              <div className="flex justify-between text-caption text-fg-2"><span>{low}</span><span>{high}</span></div></div>
          </div>); })}
        {tied.length > 0 && <p className="text-meta text-fg-2 lg:col-span-2">{name(tied[0]!.a)[1]} and {name(tied[0]!.b)[1].toLowerCase()} go together in this set{tied.length > 1 ? `, and so do ${tied.length - 1} other pairs` : ""}. A result for one may really be about the other.</p>}
      </div>
    </details>
  );
}
function Editor({ person, others, isNew, onClose, onSave }: { person: Persona; others: string[]; isNew: boolean; onClose: () => void; onSave: (p: Persona) => Promise<void> }) {
  const [draft, setP] = useState(person), [skip, setSkip] = useState(0), [busy, setBusy] = useState(false), set = (part: Partial<Persona>) => setP({ ...p, ...part });
  // The picture stays the same until their age, gender or country changes, or another one is asked for.
  const p = useMemo(() => {
    const here = draft.country === person.country, same = here && draft.gender === person.gender && Math.abs(draft.age - person.age) < 8;
    return { ...draft, face: same && !skip && person.face ? person.face : chooseFace(draft, others, here && person.face ? lookOf(person.face) : undefined, skip) };
  }, [draft, skip, person, others]);
  const words = (label: string, key: "name" | "occupation" | "country" | "language" | "gender", placeholder?: string) => <Row title={label}><Field label={label} value={p[key]} placeholder={placeholder} maxLength={key === "gender" ? 40 : 80} onChange={(v) => set({ [key]: v })} className="!w-70" /></Row>;
  const help = title("simulation", p.need);
  return (
    <Sheet open title={isNew ? "Add a visitor" : `Edit ${person.name}`} width="max-w-[600px]" onClose={onClose} onSubmit={() => { setBusy(true); void onSave({ ...p, name: p.name.trim(), occupation: p.occupation.trim(), country: p.country.trim() }).finally(() => setBusy(false)); }}
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || [p.name, p.occupation, p.country].some((v) => !v.trim())}>{isNew ? "Add visitor" : "Save"}</Button></>}>
      <div className="flex flex-col gap-6">
        <div className="flex items-center gap-3.5"><Badge person={p} size={88} /><div className="flex flex-col items-start gap-2"><p className="text-meta text-fg-2">Made by AI. Only for your reports: Claude never sees it.</p><Button onClick={() => setSkip(skip + 1)}>Another picture</Button></div></div>
        <Card title="Who they are" note={p.need !== "none" && help}>
          {words("Name", "name")}
          <Row title="Age"><NumberField label="Age" min={18} max={100} value={p.age} onChange={(v) => set({ age: Math.round(v) })} /></Row>
          {words("Job", "occupation", "primary school teacher")}{words("Country", "country")}{words("First language", "language")}
          <Row title="English"><Select label="English" value={p.english} options={ids<English>("english")} title={(v) => title("english", v)} onChange={(english) => set({ english })} /></Row>
          <Row title="Device"><Select label="Device" value={p.device} options={ids<Device>("device")} title={(v) => title("device", v)} onChange={(device) => set({ device })} /></Row>
          <Row title="Access need"><Select label="Access need" value={p.need} options={ids<Need>("need")} title={(v) => title("need", v)} onChange={(need) => set({ need })} /></Row>
        </Card>
        <Card title="Behavior" note="These steer the visit more than age, job or country do.">
          <Pad><TextArea label="Habits" maxLength={600} placeholder="How they use websites and what they care about" value={p.temperament} onChange={(temperament) => set({ temperament })} /></Pad>
          {traits.map(([key, name, low, high]) => <Row key={key} title={name}><span className="w-19 text-right text-meta text-fg-2">{low}</span><Slider label={name} value={p[key]} max={100} valueText={`${p[key]} of 100`} onChange={(v) => set({ [key]: v })} className="w-40" /><span className="w-19 text-meta text-fg-2">{high}</span></Row>)}
        </Card>
        <Card title="For grouping only" note="Claude isn’t told these, because models fill them in with stereotypes. The report can still group by them.">
          {words("Gender", "gender")}
          <Row title="Income"><Select label="Income" value={p.income} options={ids<Income>("income")} title={(v) => title("income", v)} onChange={(income) => set({ income })} /></Row>
        </Card>
      </div>
    </Sheet>
  );
}

function Write({ onClose, onDone }: { onClose: () => void; onDone: (set: string) => void }) {
  const { team } = useApp(), [audience, setAudience] = useState(""), [count, setCount] = useState(10), { busy, error, act } = useAct(), work = useRef<AbortController | null>(null);
  const write = () => act(async () => {
    const stop = (work.current = new AbortController()), about = audience.trim();
    const people = await call("people.write", { team, audience: about, count }, stop.signal);
    const id = crypto.randomUUID();
    await call("people.save", { team, id, name: about.length > 48 ? `${about.slice(0, 47).trimEnd()}…` : about, people });
    refresh("runs.sets", "credits.balance");
    onDone(id);
  });
  const close = () => { work.current?.abort(); onClose(); };
  return (
    <Sheet open title="Write visitors for your audience" onClose={close} onSubmit={() => void write()} footer={<><Button onClick={close}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !audience.trim()}>Write visitors</Button></>}>
      <div className={cx("flex flex-col gap-4", busy && "[&_textarea]:opacity-55")}>
        <TextArea autoFocus label="Audience" disabled={busy} maxLength={2000} placeholder="Independent café owners in Spain and Portugal who do their own bookkeeping" value={audience} onChange={setAudience} />
        <div className="flex items-center justify-between">Number of visitors<Select label="Number of visitors" disabled={busy} value={count} options={[5, 10, 15, 25]} title={String} onChange={setCount} className="w-28" /></div>
        <p className="text-meta text-fg-2">Everyone fits what you write here. Claude varies the rest. You can edit them afterward.</p>
        {error && <Notice text={error} />}
        {busy && <Waiting now text={`Claude is writing ${count} visitors. This can take a minute.`} />}
      </div>
    </Sheet>
  );
}
