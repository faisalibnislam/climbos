"use client";
import { cut } from "@climbos/cloud/cut";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { builtIn, spread, chooseFace, faceOf, faceUrl, lookOf, about as summary, ids, title, BUYS, COMPANY_SIZES, INBOXES, NETWORKS, WORK_LEVELS, type Device, type English, type Income, type Media, type Need, type Persona, type Trait, type SubjectType, type Work, NETS, PLACES, SCHOOLING, TOPICS, type Life, type Topic } from "@climbos/engine";
import { call, refresh, useAct } from "@/lib/call";
import { initials, plural } from "@/lib/format";
import Link from "next/link";
import { Button, Card, Check, Confirm, cx, Empty, Field, Icon, IconButton, Menu, Notice, NumberField, Pad, Radios, Row, Search, Select, Sheet, Slider, Switch, TextArea, textLink, Tip, Waiting, PageHeader } from "@/ui/kit";
import { WorldSheet } from "./world-sheet";
import { usePhone } from "@/lib/phone";
import { ChatJob, queueChat, useChatChoice } from "./chat-app";
import { EVERYDAY, useApp, type Set, spends } from "./app";
import { isBuiltIn, saveSet, useSets } from "./sets";
import { BasedOn, CustomerNotes } from "./visitors-notes";
import { ComeBack, TrafficSheet, type Late } from "./people-traffic";
import { useNoteFiles } from "@/lib/notes";

/**
 * The type of test new people are written and described for. Only a flow that names it passes one, and only for a new group:
 * people added to a group that exists keep its words, and the People page itself always writes a website's people.
 */
export const forTest = (type: SubjectType | undefined, where: "here" | "new"): { type?: SubjectType } => (type && type !== "website" && where === "new" ? { type } : {});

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
  const { team, role } = useApp(), { sets, loaded: ready } = useSets(), loaded = ready && spends(role), asked = useSearchParams().get("set");
  const [chosen, setChosen] = useState(asked ?? EVERYDAY), [find, setFind] = useState(""), [editing, setEditing] = useState<Persona | null>(null), [writing, setWriting] = useState(false), [making, setMaking] = useState(false), [matching, setMatching] = useState(false), [late, setLate] = useState<Late | null>(null), [asks, setAsks] = useState<"delete" | null>(null), [gone, setGone] = useState<Persona | null>(null), [about, setAbout] = useState(false), [world, setWorld] = useState(false);
  const { error, setError, act } = useAct(), set = sets.find((s) => s.id === chosen) ?? sets[0]!, full = set.people.length >= MOST;
  const shown = useMemo(() => { const q = find.trim().toLowerCase(); return set.people.filter((p) => !q || `${p.name} ${summary(p)} ${p.language} ${title("need", p.need)} ${title("device", p.device)}`.toLowerCase().includes(q)); }, [set, find]);
  /** Saves a group. Leave out what doesn't change; people null deletes the group, or restores a built-in one. */
  const save = (s: Set, change: Parameters<typeof saveSet>[2]) => act(() => saveSet(team, s.id, change));
  const put = (p: Persona) => save(set, { people: (now) => (now.some((x) => x.id === p.id) ? now.map((x) => (x.id === p.id ? p : x)) : [...now, p]) });
  return (
    <>
      <div className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto">
      <PageHeader title="People" subtitle="Who visits when you test" width="max-w-[1180px]" />
      <div className="px-gutter pb-28 pt-5"><div className="mx-auto w-full max-w-[1180px]">
      <div className="flex flex-wrap items-center gap-2">
        <Groups sets={sets} value={set.id} onChange={(id) => { setChosen(id); setFind(""); setError(null); }} />
        {loaded && <>
          <Button icon="plus" onClick={() => setMaking(true)}>New group</Button>
          <Button icon="globe" onClick={() => setWorld(true)}>From a country</Button>
          <span className="flex gap-2 @min-[768px]/page:ml-auto">
            <Button icon="pen" onClick={() => setAbout(true)}>Edit group</Button>
            <Menu trigger={<IconButton name="ellipsis" title={`More for ${set.name}`} />} items={[{ title: "Delete group…", danger: true, disabled: sets.length < 2, onClick: () => setAsks("delete") }]} />
          </span>
        </>}
      </div>
      {(set.basedOn || set.traffic) && <div className="flex flex-col gap-1 pt-4"><BasedOn line={set.basedOn} /><ComeBack traffic={set.traffic} /></div>}
      {ready && !loaded && <div className="pt-4"><Notice tone="amber" text="Viewers can see people but can’t create or change them." /></div>}
      <div className="flex flex-wrap items-center gap-2 pb-4 pt-6">
        <div className="mr-auto min-w-0"><h2 className="truncate text-section-title">{plural(set.people.length, "person", "people")} in {set.name}</h2>{set.about && <p className="line-clamp-2 max-w-[72ch] text-fg-2">{set.about}</p>}{loaded && full && <p className="text-meta text-fg-2">This group is full. Create people puts new ones in another group.</p>}</div>
        {set.people.length > 0 && <Search value={find} onChange={setFind} placeholder="Search people" className="w-full @min-[640px]/page:w-55" />}
        {loaded && set.people.length > 0 && <>
          <Button icon="arrow-pointer" onClick={() => setMatching(true)}>From your traffic</Button>
          {!full && <Button icon="plus" onClick={() => setEditing(blank())}>Add a person</Button>}
          <Button kind="primary" icon="sparkles" onClick={() => setWriting(true)}>Create people</Button>
        </>}
      </div>
      <div>
        {error && <div className="pb-3"><Notice text={error} /></div>}
        {late && <div className="pb-3"><Notice tone={late.tone} text={late.text}><IconButton name="xmark" kind="ghost" title="Close" className="!h-6 !w-6" onClick={() => setLate(null)} /></Notice></div>}
        {!set.people.length ? <Empty icon="users" title="Nobody in this group yet" text={spends(role) ? "Let Claude create people from the description, or add them one by one." : undefined}>{loaded && <><Button kind="primary" icon="sparkles" onClick={() => setWriting(true)}>Create people</Button><Button icon="plus" onClick={() => setEditing(blank())}>Add a person</Button><Button icon="globe" onClick={() => setMatching(true)}>From your traffic</Button></>}</Empty>
          : !shown.length && <Empty icon="magnifying-glass" title={`No one matches “${find}”`}><Button onClick={() => setFind("")}>Clear search</Button></Empty>}
        {!find.trim() && set.people.length > 1 && <Differences people={set.people} />}
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
          {shown.map((p) => (
            <li key={p.id} className="relative flex">
              <button type="button" onClick={() => setEditing(p)} className="flex w-full flex-col gap-2.5 rounded-card border border-line-2 bg-surface p-4 text-left hover:border-line-3 hover:bg-surface-2">
                <span className="flex w-full items-center gap-2.5 pr-6"><Badge person={p} size={44} /><span className="min-w-0"><span className="block truncate font-semibold">{p.name}</span><span className="block truncate text-meta text-fg-2">{summary(p)}</span></span></span>
                <span className="line-clamp-3 min-h-[57px] text-fg-2">{p.temperament}</span>
                <span className="flex gap-3 text-meta text-fg-2"><span className="flex items-center gap-1.5"><Icon name={p.device === "desktop" ? "laptop" : "mobile"} size={12} />{title("device", p.device)}</span>{p.need !== "none" && <span className="flex items-center gap-1.5 truncate"><Icon name="universal-access" size={12} />{title("need", p.need)}</span>}</span>
              </button>
              <div className="absolute right-1.5 top-2.5"><Menu trigger={<button type="button" aria-label={`More for ${p.name}`} className="grid size-9 place-items-center rounded-control text-fg-3 hover:bg-hover hover:text-fg"><Icon name="ellipsis" size={14} /></button>} items={[{ title: loaded ? "Edit…" : "Open", onClick: () => setEditing(p) }, { title: "Delete…", danger: true, disabled: !loaded, onClick: () => setGone(p) }]} /></div>
            </li>
          ))}
        </ul>
      </div>
      </div></div></div>
      {editing && <Editor person={editing} others={set.people.filter((p) => p.id !== editing.id).flatMap((p) => p.face ?? [])} canSave={loaded} error={error} isNew={!set.people.some((p) => p.id === editing.id)} onClose={() => setEditing(null)} onSave={async (p) => { if (await put(p)) setEditing(null); }} />}
      {writing && <Write set={set} onClose={() => setWriting(false)} onDone={(id) => { setWriting(false); setChosen(id); }} />}
      {about && <Sheet open title="Edit group" width="max-w-[560px]" onClose={() => setAbout(false)} footer={<><span className="mr-auto text-meta text-fg-2">Saved as you go.</span><Button kind="primary" onClick={() => setAbout(false)}>Done</Button></>}><Details key={set.id} set={set} ready={loaded} onSave={(name, text) => save(set, { name, about: text })} /></Sheet>}
      {matching && <TrafficSheet sets={sets} from={set.id} onLate={setLate} onClose={() => setMatching(false)} onDone={(id) => { setMatching(false); setFind(""); setChosen(id); }} />}
      {world && <WorldSheet onClose={() => setWorld(false)} onDone={(id) => { setWorld(false); setFind(""); setChosen(id); }} />}
      {making && <NewGroup from={set} onClose={() => setMaking(false)} onDone={(id) => { setMaking(false); setFind(""); setChosen(id); }} />}
      <Confirm open={gone !== null} title={`Delete ${gone?.name ?? "this person"}?`} text={`They leave ${set.name} for the whole team. Reports keep them.`} actions={[{ title: "Delete", danger: true, onClick: () => { const id = gone!.id; void save(set, { people: (now) => now.filter((x) => x.id !== id) }); } }]} onClose={() => setGone(null)} />
      <Confirm open={asks === "delete"} title={`Delete “${set.name}”?`} text="The whole team loses this group. Reports keep the people they were made with." actions={[{ title: "Delete", danger: true, onClick: () => { setChosen(sets.find((s) => s.id !== set.id)!.id); void save(set, isBuiltIn(set.id) ? { people: [], hidden: true } : { people: null }); } }]} onClose={() => setAsks(null)} />
    </>
  );
}

/** The most people a group holds. */
const MOST = 50;
const FEW = 5;
/** Buttons while there are few groups, a menu when there are more. */
function Groups({ sets, value, onChange }: { sets: Set[]; value: string; onChange: (id: string) => void }) {
  const phone = usePhone();
  if (sets.length > (phone ? 3 : FEW)) return <Select label="Group" value={value} options={sets.map((s) => s.id)} title={(id) => sets.find((s) => s.id === id)?.name ?? ""} note={(id) => plural(sets.find((s) => s.id === id)?.people.length ?? 0, "person", "people")} onChange={onChange} className="w-72 max-w-full" />;
  return <div role="group" aria-label="Group" className="flex min-w-0 flex-wrap gap-1.5">{sets.map((s) => <button key={s.id} type="button" aria-pressed={s.id === value} onClick={() => onChange(s.id)} className={cx("h-9 max-w-full truncate rounded-control border px-3 font-medium", s.id === value ? "border-leaf bg-lime-soft text-fg" : "border-line-2 text-fg-2 hover:bg-hover hover:text-fg")}>{s.name} <span className="font-normal tabular-nums">{s.people.length}</span></button>)}</div>;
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
      <summary className="flex cursor-pointer list-none items-center gap-2.5 p-4 [&::-webkit-details-marker]:hidden"><Icon name="chevron-right" size={11} className="text-fg-3 group-open:rotate-90" /><span className="flex min-w-0 flex-wrap gap-x-2.5"><span className="font-semibold">How they differ</span><span className="min-w-0 text-fg-2">{words}</span></span></summary>
      <div className="grid gap-x-10 gap-y-3 border-t border-line p-4 @min-[1024px]/page:grid-cols-2">
        {rows.map((r) => { const [, label, low, high] = name(r.trait); return (
          <div key={r.trait} className="grid grid-cols-[6rem_1fr] items-center gap-3">
            <span className="text-right">{label}</span>
            <div><div role="img" aria-label={`${label}: ${r.values.length} people from ${Math.min(...r.values)} to ${Math.max(...r.values)} of 100`} className="relative h-5 rounded-control bg-surface-2">{r.values.map((v, i) => <span key={i} className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-leaf/60" style={{ left: `${3 + v * 0.94}%` }} />)}</div>
              <div className="flex justify-between text-caption text-fg-2"><span>{low}</span><span>{high}</span></div></div>
          </div>); })}
        {tied.length > 0 && <p className="text-meta text-fg-2 @min-[1024px]/page:col-span-2">{name(tied[0]!.a)[1]} and {name(tied[0]!.b)[1].toLowerCase()} go together in this set{tied.length > 1 ? `, and so do ${tied.length - 1} other pairs` : ""}. A result for one may really be about the other.</p>}
      </div>
    </details>
  );
}
const levels: Record<Work["level"], string> = { individual: "Employee", manager: "Manager", director: "Director", executive: "Executive", owner: "Owner" };
const sizes: Record<Work["companySize"], string> = { "1-10": "1–10 people", "11-50": "11–50 people", "51-200": "51–200 people", "201-1000": "201–1,000 people", "1000+": "Over 1,000 people" };
const buying: Record<Work["buys"], string> = { decides: "Decides", influences: "Has a say", uses: "Uses what others choose", none: "No part" };
const networks: Record<Media["networks"][number], string> = { linkedin: "LinkedIn", x: "X", instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok", youtube: "YouTube", threads: "Threads" };
const inboxes: Record<Media["inbox"], string> = { light: "Light", busy: "Busy", overflowing: "Overflowing" };
const newWork = (): Work => ({ level: "individual", industry: "", companySize: "11-50", buys: "uses" });
const newMedia = (): Media => ({ networks: [], inbox: "busy", adBlocker: false });

/** Where they work and how they use social networks and email. Only test types that need them tell Claude. */
export function WorkAndMedia({ p, set }: { p: Persona; set: (part: Partial<Persona>) => void }) {
  const work = (part: Partial<Work>) => set({ work: { ...(p.work ?? newWork()), ...part } }), media = (part: Partial<Media>) => set({ media: { ...(p.media ?? newMedia()), ...part } });
  return (
    <Card title="Work and media" note="Claude is told these only in test types that need them.">
      <Row title="At work"><Switch label="At work" on={!!p.work} onChange={(on) => set({ work: on ? newWork() : undefined })} /></Row>
      {p.work && <>
        <Row title="Level"><Select label="Level" value={p.work.level} options={[...WORK_LEVELS]} title={(v) => levels[v]} onChange={(level) => work({ level })} /></Row>
        <Row title="Industry"><Field label="Industry" value={p.work.industry} placeholder="software" maxLength={80} onChange={(industry) => work({ industry })} className="!w-70" /></Row>
        <Row title="Company size"><Select label="Company size" value={p.work.companySize} options={[...COMPANY_SIZES]} title={(v) => sizes[v]} onChange={(companySize) => work({ companySize })} /></Row>
        <Row title="Buying"><Select label="Buying" value={p.work.buys} options={[...BUYS]} title={(v) => buying[v]} onChange={(buys) => work({ buys })} /></Row>
      </>}
      <Row title="Social and email"><Switch label="Social and email" on={!!p.media} onChange={(on) => set({ media: on ? newMedia() : undefined })} /></Row>
      {p.media && <>
        <Pad><div className="grid grid-cols-2 gap-x-4 @min-[640px]/page:grid-cols-3">{NETWORKS.map((n) => <Check key={n} label={networks[n]} on={p.media!.networks.includes(n)} onChange={(on) => media({ networks: NETWORKS.filter((x) => (x === n ? on : p.media!.networks.includes(x))) })} />)}</div></Pad>
        <Row title="Inbox"><Select label="Inbox" value={p.media.inbox} options={[...INBOXES]} title={(v) => inboxes[v]} onChange={(inbox) => media({ inbox })} /></Row>
        <Row title="Ad blocker"><Switch label="Ad blocker" on={p.media.adBlocker} onChange={(adBlocker) => media({ adBlocker })} /></Row>
      </>}
    </Card>
  );
}

const places: Record<Life["place"], string> = { metropolis: "A very large city", city: "A city", town: "A small town", village: "A village" }, nets: Record<Life["net"], string> = { fast: "Fast", patchy: "Drops now and then", slow: "Slow" }, schools: Record<Life["schooling"], string> = { primary: "Primary school", secondary: "Secondary school", vocational: "Vocational training", degree: "Degree" };
const topics: Record<Topic, [string, string]> = { food: ["Food", "You don’t eat meat."], faith: ["Observance", "You fast for a month each year."], money: ["Money", "You avoid loans."], family: ["Family", "You look after your parents."], public: ["Public life", "You want better buses."] };
const newLife = (): Life => ({ place: "city", region: "", home: "alone", net: "fast", schooling: "secondary", pays: [] });
/** Ways to pay, typed with commas between. The field keeps what is typed, so a comma can be typed and deleted; the person gets the list. */
function Pays({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [typed, setTyped] = useState(value.join(", "));
  return <Field label="Pays online with" value={typed} placeholder="credit card, PayPal" maxLength={200} onChange={(v) => { setTyped(v); onChange(v.split(",").map((x) => x.trim().slice(0, 40).trim()).filter(Boolean).slice(0, 5)); }} className="!w-70" />;
}
/** Where and how they live. Habits are told only when a test is about their topic. */
export function HomeAndHabits({ p, set }: { p: Persona; set: (part: Partial<Persona>) => void }) {
  const l = p.life, life = (part: Partial<Life>) => set({ life: { ...(l ?? newLife()), ...part } });
  const habit = (t: Topic, v: string) => { const next = { ...l?.habits, [t]: v }; if (!v) delete next[t]; life({ habits: Object.keys(next).length ? next : undefined }); };
  return (
    <Card title="Home and habits" note="Claude is told where they live when it matters, and a habit only when a test is about it.">
      <Row title="Home"><Switch label="Home" on={!!l} onChange={(on) => set({ life: on ? newLife() : undefined })} /></Row>
      {l && <>
        <Row title="Lives in"><Select label="Lives in" value={l.place} options={[...PLACES]} title={(v) => places[v]} onChange={(place) => life({ place })} /></Row>
        <Row title="Region"><Field label="Region" value={l.region} placeholder="Khulna Division" maxLength={80} onChange={(region) => life({ region })} className="!w-70" /></Row>
        <Row title="With"><Field label="With" value={l.home} placeholder="with a partner and two children" maxLength={120} onChange={(home) => life({ home })} className="!w-70" /></Row>
        <Row title="Internet"><Select label="Internet" value={l.net} options={[...NETS]} title={(v) => nets[v]} onChange={(net) => life({ net })} /></Row>
        <Row title="Pays online with"><Pays value={l.pays} onChange={(pays) => life({ pays })} /></Row>
        <Row title="Schooling" note="Never told to Claude"><Select label="Schooling" value={l.schooling} options={[...SCHOOLING]} title={(v) => schools[v]} onChange={(schooling) => life({ schooling })} /></Row>
        {TOPICS.map((t) => <Row key={t} title={topics[t][0]}><Field label={topics[t][0]} value={l.habits?.[t] ?? ""} placeholder={topics[t][1]} maxLength={200} onChange={(v) => habit(t, v)} className="!w-70" /></Row>)}
      </>}
    </Card>
  );
}
/** A home as it is stored: without the ends of what was still being typed. */
const tidyLife = (l: Life): Life => ({ ...l, region: l.region.trim(), home: l.home.trim() || "alone", ...(l.habits ? { habits: Object.fromEntries(Object.entries(l.habits).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v)) } : {}) });

function Editor({ person, others, isNew, canSave, error, onClose, onSave }: { person: Persona; /** Why the last save didn’t work. */ error?: string | null; others: string[]; isNew: boolean; /** Viewers may look, not change. */ canSave: boolean; onClose: () => void; onSave: (p: Persona) => Promise<void> }) {
  const [draft, setP] = useState(person), [skip, setSkip] = useState(0), [busy, setBusy] = useState(false), set = (part: Partial<Persona>) => setP({ ...p, ...part });
  // The picture stays the same until their age, gender or country changes, or another one is asked for.
  const p = useMemo(() => {
    const here = draft.country === person.country, same = here && draft.gender === person.gender && Math.abs(draft.age - person.age) < 8;
    return { ...draft, face: same && !skip && person.face ? person.face : chooseFace(draft, others, here && person.face ? lookOf(person.face) : undefined, skip) };
  }, [draft, skip, person, others]);
  const words = (label: string, key: "name" | "occupation" | "country" | "language" | "gender", placeholder?: string) => <Row title={label}><Field label={label} value={p[key]} placeholder={placeholder} maxLength={key === "gender" ? 40 : 80} onChange={(v) => set({ [key]: v })} className="!w-70" /></Row>;
  const help = title("simulation", p.need);
  return (
    <Sheet open title={isNew ? "Add a person" : canSave ? `Edit ${person.name}` : person.name} width="max-w-[600px]" onClose={onClose} onSubmit={() => { if (!canSave) return; setBusy(true); void onSave({ ...p, name: p.name.trim(), occupation: p.occupation.trim(), country: p.country.trim(), ...(p.work ? { work: { ...p.work, industry: p.work.industry.trim() } } : {}), ...(p.life ? { life: tidyLife(p.life) } : {}) }).finally(() => setBusy(false)); }}
      footer={!canSave ? <><span className="mr-auto text-meta text-fg-2">Viewers can’t change people.</span><Button onClick={onClose}>Close</Button></> : <><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || [p.name, p.occupation, p.country, ...(p.work ? [p.work.industry] : []), ...(p.life ? [p.life.region] : [])].some((v) => !v.trim())}>{isNew ? "Add a person" : "Save"}</Button></>}>
      <div className="flex flex-col gap-6">
        {error && <Notice text={error} />}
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
        <WorkAndMedia p={p} set={set} />
        <HomeAndHabits p={p} set={set} />
        <Card title="For grouping only" note="Claude isn’t told these, because models fill them in with stereotypes. The report can still group by them.">
          {words("Gender", "gender")}
          <Row title="Income"><Select label="Income" value={p.income} options={ids<Income>("income")} title={(v) => title("income", v)} onChange={(income) => set({ income })} /></Row>
        </Card>
      </div>
    </Sheet>
  );
}

/** The count choices, and any other number up to what's left. */
function Count({ value, onChange, most, disabled }: { value: number; onChange: (n: number) => void; most: number; disabled?: boolean }) {
  const presets = [5, 10, 15, 25, 50].filter((n) => n <= most), [custom, setCustom] = useState(!presets.includes(value));
  return (
    <div className="flex items-center justify-between gap-3">Number of visitors
      <div className="flex items-center gap-2">
        {custom && <NumberField label="Custom number of visitors" value={value} min={1} max={most} onChange={onChange} className="w-20" />}
        <Select label="Number of visitors" disabled={disabled} value={custom ? 0 : value} options={[...presets, 0]} title={(n) => (n ? String(n) : "Custom…")} onChange={(n) => { setCustom(!n); onChange(n || Math.min(value, most)); }} className="w-28" />
      </div>
    </div>
  );
}

/** Claude writes more people into the group on screen. */
/** People Claude has written for a request. Kept until they are saved, so trying again after a failure doesn’t pay for new ones. */
type Written = { key: string; id: string; people: Persona[]; basedOn?: string };
function Write({ set, onClose, onDone, type }: { set: Set; onClose: () => void; onDone: (group: string) => void; /** The type of test the people are for, from a flow that knows it. */ type?: SubjectType }) {
  const { team } = useApp(), room = 50 - set.people.length, [where, setWhere] = useState<"here" | "new">(room > 0 ? "here" : "new"), [name, setName] = useState("");
  const most = where === "here" ? room : 50, [audience, setAudience] = useState(set.about), [count, setCount] = useState(Math.min(10, room > 0 ? room : 10)), { busy, error, setError, act } = useAct(), work = useRef<AbortController | null>(null), written = useRef<Written | null>(null);
  const [fromCustomers, setFromCustomers] = useState(false), [pasted, setPasted] = useState(""), notes = useNoteFiles(team);
  // Notes count once they are all uploaded. With notes, the description may stay empty.
  const noted = fromCustomers && (pasted.trim().length > 0 || notes.files().length > 0), notesReady = !fromCustomers || notes.ready();
  const n = Math.min(count, most), ok = (audience.trim() || noted) && notesReady && n >= 1 && (where === "here" || name.trim()), { chat, picker } = useChatChoice(), [job, setJob] = useState<string | null>(null);
  const write = () => act(async () => {
    const from = noted ? { notes: pasted.trim(), files: notes.ids() } : {};
    // The server deletes the files once it has read them, whether or not writing works.
    const read = <T,>(p: Promise<T>) => p.finally(() => { if (noted) notes.used(); });
    if (chat) { setJob(await read(queueChat(team, chat, { kind: "visitors", audience: audience.trim(), count: n, ...from, ...forTest(type, where), ...(where === "here" ? { set: set.id } : { name: name.trim() }) }))); return; }
    const stop = (work.current = new AbortController());
    const asked = { audience: audience.trim(), count: n, ...from, ...forTest(type, where) }, key = JSON.stringify(asked);
    if (written.current?.key !== key) written.current = { key, id: crypto.randomUUID(), ...(await read(call("people.write", { team, ...asked }, stop.signal))) };
    const { people, basedOn } = written.current, id = where === "here" ? set.id : written.current.id;
    // A new group from notes alone has no description yet: Claude writes one from its people, as New group does.
    const about = cut(audience.trim(), 200) || (where === "new" && people.length ? await call("people.describe", { team, people, ...forTest(type, where) }, stop.signal).catch(() => "") : "");
    if (where === "here") await saveSet(team, id, { people: (now) => [...now, ...people].slice(0, 50), traffic: "", ...(basedOn ? { basedOn } : {}) });
    else await call("people.save", { team, id, name: name.trim(), about, people, ...(basedOn ? { basedOn } : {}) });
    refresh("runs.sets", "credits.balance");
    onDone(id);
  });
  const close = () => { work.current?.abort(); onClose(); };
  return (
    <Sheet open title="Create people" onClose={close} onSubmit={() => { if (ok) void write(); }} footer={<><Button onClick={close}>Cancel</Button><Button kind="primary" icon="sparkles" type="submit" disabled={busy || !ok || job !== null}>{busy ? "Creating…" : chat ? `Hand to ${chat}` : `Create ${plural(n, "person", "people")}`}</Button></>}>
      <div className={cx("flex flex-col gap-4", busy && "[&_input]:opacity-55 [&_textarea]:opacity-55")}>
        <label className="flex flex-col gap-1.5"><span className="font-medium">Who they are</span>
          <TextArea autoFocus label="Audience" disabled={busy} maxLength={2000} placeholder={noted ? "Optional with notes: people like the customers in them" : "Independent café owners in Spain and Portugal who do their own bookkeeping"} value={audience} onChange={setAudience} />
          <span className="text-meta text-fg-2">Everyone fits what you write here. Claude varies the rest.</span>
        </label>
        <CustomerNotes on={fromCustomers} onTurn={(on) => { setFromCustomers(on); if (!on) notes.forget(); }} text={pasted} onText={setPasted} files={notes.files()} onAdd={notes.add} onRemove={notes.remove} onRetry={notes.retry} disabled={busy || job !== null} />
        <div className="flex flex-col gap-1.5">
          <span className="font-medium">Where they go</span>
          <Radios<"here" | "new"> label="Where they go" value={where} onChange={(v) => { if (!busy && (v === "new" || room > 0)) setWhere(v); }} options={[
            { id: "here", title: `Add to ${set.name}`, note: room > 0 ? `It has room for ${plural(room, "more person", "more people")}.` : "It’s full: a group holds up to 50 people." },
            { id: "new", title: "Make a new group", note: "Up to 50 people, with what you wrote as its description." },
          ]} />
          {where === "new" && <Field label="New group name" value={name} maxLength={80} disabled={busy} placeholder="Name of the new group" onChange={setName} />}
        </div>
        <Count value={n} onChange={setCount} most={most} disabled={busy} />
        {picker && !job && <div className="flex items-center justify-between gap-3"><span className="font-medium">Done by</span>{picker}</div>}
        {job && <ChatJob uuid={job} done={(j) => { if (j.status !== "done") { setJob(null); setError(j.status === "cancelled" ? "Cancelled. Nobody was added." : j.error ?? "The chat app couldn’t create them."); return; } refresh("runs.sets"); onDone((JSON.parse(j.result ?? "{}") as { set?: string }).set ?? set.id); }} />}
        {error && <Notice text={error} />}
        {busy && <Waiting now text={noted ? `Claude is reading your notes and creating ${plural(n, "person", "people")}. This can take a minute.` : `Claude is creating ${plural(n, "person", "people")}. This can take a minute.`} />}
      </div>
    </Sheet>
  );
}

/** The group's name and description, saved when you leave the field. */
function Details({ set, ready, onSave }: { set: Set; ready: boolean; onSave: (name: string, about: string) => Promise<unknown> }) {
  const { team } = useApp(), [name, setName] = useState(set.name), [about, setAbout] = useState(set.about), saved = useRef({ name: set.name, about: set.about }), { busy, error, act } = useAct();
  const keep = (a = about) => {
    const n = name.trim() || set.name;
    setName(n);
    if (ready && (n !== saved.current.name || a.trim() !== saved.current.about)) { saved.current = { name: n, about: a.trim() }; void onSave(n, a.trim()); }
  };
  // Closing with Escape takes the field away before it is left, so what was typed is kept then too.
  const last = useRef(keep);
  useEffect(() => { last.current = keep; });
  useEffect(() => () => last.current(), []);
  const describe = () => act(async () => { const text = await call("people.describe", { team, people: set.people }); const n = name.trim() || set.name; setAbout(text); saved.current = { name: n, about: text }; await onSave(n, text); refresh("credits.balance"); });
  const enter = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") e.currentTarget.blur(); };
  return (
    <section aria-label="This group" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5"><span className="font-medium">Name</span><Field label="Group name" value={name} maxLength={80} disabled={!ready} onChange={setName} onBlur={() => keep()} onKeyDown={enter} /></div>
      <div className="flex flex-col gap-1.5">
        <span className="font-medium">Description</span>
        <TextArea label="Group description" rows={3} value={about} maxLength={200} disabled={!ready || busy} placeholder="Who these people are, in a sentence or two" onChange={setAbout} onBlur={() => keep()} />
        <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-fg-2">
          <span>{about.length} of 200 characters</span>
          {set.people.length ? <Button icon="sparkles" disabled={!ready || busy} onClick={() => void describe()}>{busy ? "Writing…" : "Write for me"}</Button> : <span>Claude can describe the group once it has people.</span>}
        </div>
      </div>
      {error && <Notice text={error} />}
    </section>
  );
}

/** A new group: a name, a description, and where its people come from. */
function NewGroup({ from, onClose, onDone, type }: { from: Set; onClose: () => void; onDone: (id: string) => void; /** The type of test the group is for, from a flow that knows it. */ type?: SubjectType }) {
  const { team } = useApp(), [name, setName] = useState(""), [about, setAbout] = useState(""), [fill, setFill] = useState<"write" | "empty" | "copy">("write"), [count, setCount] = useState(10);
  const { busy, error, act } = useAct(), work = useRef<AbortController | null>(null), written = useRef<Written | null>(null), [step, setStep] = useState("");
  const make = () => act(async () => {
    const stop = (work.current = new AbortController()), text = about.trim(), key = JSON.stringify([fill, text, count]);
    setStep(fill === "write" ? `Claude is creating ${plural(count, "person", "people")}. This can take a minute.` : "Making the group");
    if (written.current?.key !== key) written.current = { key, id: crypto.randomUUID(), people: fill === "write" ? (await call("people.write", { team, audience: text, count, ...forTest(type, "new") }, stop.signal)).people : fill === "copy" ? from.people : [] };
    const { id, people } = written.current;
    let described = text;
    if (!described && people.length) { setStep("Claude is describing the group"); described = await call("people.describe", { team, people, ...forTest(type, "new") }, stop.signal).catch(() => ""); }
    await call("people.save", { team, id, name: name.trim(), about: described, people });
    refresh("runs.sets", "credits.balance");
    onDone(id);
  });
  const close = () => { work.current?.abort(); onClose(); };
  const choices: { id: typeof fill; title: string; note: string }[] = [
    { id: "write", title: "Claude creates them", note: "Everyone fits the description. Claude varies the rest." },
    { id: "empty", title: "Start empty", note: "Add people yourself, or with Create people later." },
    { id: "copy", title: `Copy ${from.name}`, note: `Starts with its ${plural(from.people.length, "person", "people")}, to change as you like.` },
  ];
  const ok = name.trim() && (fill !== "write" || about.trim());
  return (
    <Sheet open title="New group" onClose={close} onSubmit={() => { if (ok) void make(); }} footer={<><Button onClick={close}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !ok}>Make group</Button></>}>
      <div className={cx("flex flex-col gap-4", busy && "opacity-55")}>
        <label className="flex flex-col gap-1.5"><span className="font-medium">Name</span><Field autoFocus label="Group name" value={name} maxLength={80} disabled={busy} placeholder="Café owners in Iberia" onChange={setName} /></label>
        <label className="flex flex-col gap-1.5">
          <span className="font-medium">Description</span>
          <TextArea label="Group description" rows={2} value={about} maxLength={200} disabled={busy} placeholder={fill === "write" ? "Independent café owners in Spain and Portugal who do their own bookkeeping" : "Leave empty and Claude writes it from the people"} onChange={setAbout} />
          <span className="text-meta text-fg-2">{about.length} of 200 characters{fill === "write" ? ". Claude writes the people from it." : ""}</span>
        </label>
        <div className="flex flex-col gap-1.5">
          <span className="font-medium">People</span>
          <Radios<typeof fill> label="Where the people come from" value={fill} onChange={(v) => { if (!busy) setFill(v); }} options={choices.filter((c) => c.id !== "copy" || from.people.length)} />
        </div>
        {fill === "write" && <Count value={count} onChange={setCount} most={50} disabled={busy} />}
        {error && <Notice text={error} />}
        {busy && <Waiting now text={step} />}
      </div>
    </Sheet>
  );
}

/** A short look at a group: some faces, who they are, and a way to see them all. Used where a test picks its visitors. */
export function Glance({ set }: { set: Set }) {
  const p = set.people, ages = p.map((x) => x.age), phones = p.filter((x) => x.device === "phone").length, countries = new Set(p.map((x) => x.country)).size, needs = p.filter((x) => x.need !== "none").length;
  const facts = p.length ? [plural(p.length, "person", "people"), `aged ${Math.min(...ages)} to ${Math.max(...ages)}`, plural(countries, "country", "countries"), `${phones} on phones, ${p.length - phones} on computers`, ...(needs ? [`${needs} with an access need`] : [])] : ["Nobody in this group yet"];
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2 py-3 @min-[640px]/page:flex-nowrap">
      <span className="flex shrink-0 pt-0.5">{p.slice(0, 5).map((x, n) => <span key={x.id} className={cx("rounded-full ring-2 ring-surface", n > 0 && "-ml-2")}><Badge person={x} size={28} /></span>)}</span>
      <div className="order-last flex min-w-0 basis-full flex-col @min-[640px]/page:order-none @min-[640px]/page:flex-1 @min-[640px]/page:basis-0 gap-0.5">
        <span className="text-meta text-fg-2">{facts.join(" · ")}</span>
        {set.about && <p className="text-fg">{set.about}</p>}
      </div>
      <Link href={`/app/visitors?set=${encodeURIComponent(set.id)}`} className={cx(textLink, "ml-auto shrink-0 pt-0.5 text-meta")}>See people</Link>
    </div>
  );
}
