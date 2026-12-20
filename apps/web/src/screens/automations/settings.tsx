"use client";
// What one step does. Everything saves by itself.
import { useId, useRef, useState, type ReactNode } from "react";
import type { Field as Column, Value } from "@climbos/crm";
import { DID, type Graph, type Problem, type Step, type Trigger } from "@climbos/cloud/graph";
import { useData } from "@/lib/call";
import { day as showDate, DOLLAR } from "@/lib/format";
import { Combobox, MultiCombobox, type Option } from "@/ui/combobox";
import { DateField, TimeField } from "@/ui/date";
import { FilterBuilder, type AnyFilter } from "@/ui/filters";
import { Button, Check, Copy, Field, Icon, IconButton, Menu, NumberField, Segmented, Select, TextArea } from "@/ui/kit";
import { useApp } from "../app";
import { holes, HEARS, startId, STARTS, type Auto, type Choices, type Main } from "./choices";
import { EmailBody } from "./email";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], MAIN = ["person", "company", "deal"] as const;
const Part = ({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) => <div className="flex flex-col gap-1.5"><span className="font-medium">{title}</span>{children}{note && <p className="text-meta text-fg-2">{note}</p>}</div>;
const Days = ({ label, value, onChange, min = 1, max = 365, after = "days" }: { label: string; value: number; onChange: (n: number) => void; min?: number; max?: number; after?: string }) => <span className="flex items-center gap-2"><NumberField label={label} value={value} onChange={(n) => onChange(Math.round(n))} min={min} max={max} className="!w-16" />{after}</span>;

type Hole = { key: string; title: string };
const SAMPLE: Record<string, string> = { firstName: "Ann", name: "Ann Lee", jobTitle: "Buyer", email: "ann@example.com", "company.name": "Acme", "deal.name": "Spring order", "trigger.number": "INV-0042", "trigger.due": "12 June", "trigger.page": "/pricing" };
/** The first line with a field in it, as someone gets it, and as someone whose field is empty gets it. */
export function asRead(text: string, holes: Hole[]): { full: string; empty: string | null } | null {
  const hole = /\{\{\s*([A-Za-z][\w.-]*)\s*(?:\|([^{}]*))?\}\}/g, line = text.split("\n").find((l) => l.search(hole) >= 0)?.trim().slice(0, 300);
  if (!line) return null;
  const full = line.replace(hole, (_, k: string) => SAMPLE[k] ?? holes.find((h) => h.key.split("|")[0] === k)?.title.toLowerCase() ?? ""), empty = line.replace(hole, (_, k: string, or?: string) => or?.trim() ?? (k.startsWith("trigger.") || k === "email" ? SAMPLE[k] ?? holes.find((h) => h.key === k)?.title.toLowerCase() ?? "" : ""));
  return { full, empty: empty === full ? null : empty.trim() };
}
/** A text with a menu that puts in something about the person. */
export function Words({ title, value, onChange, holes: l, long, rows = 4, note, placeholder, max }: { title: string; value: string; onChange: (v: string) => void; holes: Hole[]; long?: boolean; rows?: number; note?: ReactNode; placeholder?: string; max?: number }) {
  const id = useId(), box = useRef<HTMLDivElement>(null), read = asRead(value, l), put = (key: string) => { const el = box.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input,textarea"), a = el?.selectionStart ?? value.length, b = el?.selectionEnd ?? a, hole = `{{${key}}}`; onChange(value.slice(0, a) + hole + value.slice(b)); setTimeout(() => { el?.focus(); el?.setSelectionRange(a + hole.length, a + hole.length); }, 50); };
  return (
    <div ref={box} className="flex flex-col gap-1.5"><div className="flex items-center justify-between"><span id={id} className="font-medium">{title}</span><Menu trigger={<button type="button" className="rounded-tiny text-meta text-sage hover:underline">Put in a field</button>} items={l.map((h) => ({ title: h.title, onClick: () => put(h.key) }))} /></div>
      {long ? <TextArea label={title} value={value} onChange={onChange} rows={rows} placeholder={placeholder} maxLength={max ?? 20_000} /> : <Field label={title} value={value} onChange={onChange} placeholder={placeholder} maxLength={max ?? 500} />}{read && <p className="text-meta text-fg-2">Reads “{read.full}”{read.empty === null ? "." : <>, or “{read.empty}” when that isn’t known.</>}</p>}{note && <p className="text-meta text-fg-2">{note}</p>}</div>
  );
}
function Who({ title, value, choices: c, onChange }: { title: string; value: string; choices: Choices; onChange: (v: string) => void }) {
  const options = c.members && [{ id: "owner", title: "Whoever it’s assigned to", icon: "user" as const }, ...c.members];
  return <Part title={title} note={value === "owner" ? "If nobody is assigned, it goes to the person who turned this on." : undefined}><Combobox label={title} value={value || null} options={options} onChange={(v) => v && onChange(v)} className="w-full" /></Part>;
}
function Rule({ title, of, value, choices: c, onChange }: { title?: string; of: Main; value: unknown; choices: Choices; onChange: (f: AnyFilter) => void }) {
  const f = (value as AnyFilter | undefined) ?? { match: "all", rules: [] }, inside = <FilterBuilder names={of === "person" ? "People" : of === "company" ? "Companies" : "Deals"} fields={c.looks[of]} doings={of === "person" ? c.doings : []} value={f} onChange={onChange} />;
  return title ? <Part title={title}>{inside}</Part> : inside;
}

// When

function Pages({ value, onChange }: { value: string[]; onChange: (l: string[]) => void }) {
  const [text, setText] = useState(""), add = () => { const p = text.trim().replace(/^https?:\/\/[^/]+/i, "") || ""; if (!p) return; const path = p.startsWith("/") ? p : `/${p}`; if (!value.includes(path)) onChange([...value, path]); setText(""); };
  return <div className="flex flex-col gap-1.5">{value.map((p) => <span key={p} className="flex items-center gap-1"><span className="min-w-0 flex-1 truncate">{p}</span><IconButton name="xmark" title={`Remove ${p}`} kind="ghost" onClick={() => onChange(value.filter((x) => x !== p))} /></span>)}<span className="flex gap-2"><Field label="Page" placeholder="/pricing" value={text} onChange={setText} onBlur={add} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} /><Button onClick={add}>Add</Button></span></div>;
}
export function StartSettings({ graph: g, data, choices: c, onChange }: { graph: Graph; data: Auto; choices: Choices; onChange: (t: Trigger, tag?: string) => void }) {
  const t = g.trigger, now = startId(t), known = STARTS.some((s) => s.id === now), options: Option[] = [...STARTS, ...(now && !known && t.kind === "happening" && t.what ? [{ id: now, title: `Someone ${DID[t.what]}` }] : [])], d = t.kind === "happening" ? c.details(t.what) : null;
  const of = "of" in t ? t.of : t.kind === "happening" && t.what?.startsWith("company.") ? "company" : "person", one = t.kind === "happening" ? t.what : undefined, changes = one === "person.changed" || one === "company.changed" || one === "deal.changed" ? c.fields[one.split(".")[0] as Main] : null;
  const time = "time" in t && <Part title="At"><TimeField label="At what time" value={t.time} onChange={(v) => v && onChange({ ...t, time: v })} className="w-full" /></Part>;
  return (
    <>
      <Part title="What starts it"><Combobox label="What starts it" placeholder="Choose what starts it" value={now} options={options} onChange={(id) => { const s = STARTS.find((x) => x.id === id); if (s && id !== now) onChange(s.make()); }} className="w-full" /></Part>
      {t.kind === "happening" && d && <Part title={`Which ${d.word}`} note={d.options?.length === 0 ? `There is nothing to choose yet. It starts for any ${d.word}.` : undefined}><MultiCombobox label={`Which ${d.word}`} placeholder={one?.startsWith("segment.") ? "Choose a segment" : "Any"} value={t.details} options={d.options} known={t.details.map((x) => ({ id: x, title: c.names[x] ?? data.names[x] ?? x }))} onChange={(details) => onChange({ ...t, details })} className="w-full" /></Part>}
      {t.kind === "happening" && one === "site.visited" && <Part title="Which page" note="Leave it empty for any page."><Pages value={t.details} onChange={(details) => onChange({ ...t, details })} /></Part>}
      {t.kind === "happening" && changes && <Part title="Which field"><MultiCombobox label="Which field" placeholder="Any field" value={t.fields ?? []} options={changes.map((f) => ({ id: f.key, title: f.label }))} onChange={(l) => onChange({ ...t, fields: l.length ? l : undefined })} className="w-full" /></Part>}
      {t.kind === "happening" && (one === "site.visited" || one === "email.clicked" || one === "form.filled") && <div className="flex flex-col gap-1.5"><Check label="Only when it happens more than once" on={Boolean(t.times)} onChange={(v) => onChange({ ...t, times: v ? { n: 2, days: 7 } : undefined })} />{t.times && <span className="flex flex-wrap items-center gap-2 pl-6.5"><NumberField label="How many times" value={t.times.n} onChange={(n) => onChange({ ...t, times: { ...t.times!, n: Math.round(n) } })} min={1} max={100} className="!w-14" />times in<NumberField label="In this many days" value={t.times.days} onChange={(n) => onChange({ ...t, times: { ...t.times!, days: Math.round(n) } })} min={1} max={365} className="!w-14" />days</span>}</div>}
      {t.kind === "clock" && <><Part title="How often"><Segmented label="How often" value={t.every} options={[{ id: "day", title: "Day" }, { id: "week", title: "Week" }, { id: "month", title: "Month" }]} onChange={(every) => onChange({ ...t, every, weekday: every === "week" ? (t.weekday ?? 1) : undefined, day: every === "month" ? (t.day ?? 1) : undefined })} /></Part>
        {t.every === "week" && <Part title="On"><Select label="Day of the week" value={t.weekday ?? 1} options={[1, 2, 3, 4, 5, 6, 0]} title={(n) => DAYS[n]!} onChange={(weekday) => onChange({ ...t, weekday })} className="w-full" /></Part>}{t.every === "month" && <Part title="On day" note={(t.day ?? 1) > 28 ? "In a shorter month it’s the last day." : undefined}><NumberField label="Day of the month" value={t.day ?? 1} onChange={(n) => onChange({ ...t, day: Math.round(n) })} min={1} max={31} /></Part>}</>}
      {t.kind === "date" && <><Part title="The date in"><div className="flex gap-2"><Select label="Whose field" value={t.of} options={MAIN} title={(m) => ({ person: "Person", company: "Company", deal: "Deal" })[m]} onChange={(m) => onChange({ ...t, of: m, field: undefined, filter: undefined })} className="w-28" /><Combobox label="Field with the date" value={t.field ?? null} options={c.fields[t.of].filter((f) => f.type === "date" || f.type === "time").map((f) => ({ id: f.key, title: f.label }))} onChange={(f) => onChange({ ...t, field: f ?? undefined })} className="min-w-0 flex-1" /></div></Part>
        <Part title="When"><span className="flex items-center gap-2">{t.days !== 0 && <NumberField label="How many days" value={Math.abs(t.days)} onChange={(n) => onChange({ ...t, days: Math.max(1, Math.round(n)) * Math.sign(t.days) })} min={1} max={365} className="!w-16" />}<Select label="Before or after" value={Math.sign(t.days)} options={[-1, 0, 1]} title={(s) => (s < 0 ? "days before" : s ? "days after" : "On the day")} onChange={(s) => onChange({ ...t, days: s * (Math.abs(t.days) || 1) })} className="w-36" /></span></Part></>}
      {t.kind === "quiet" && <><Part title="Quiet for"><Days label="Days in one stage" value={t.days} onChange={(days) => onChange({ ...t, days })} /></Part><Part title="In which stage"><MultiCombobox label="In which stage" placeholder="Any open stage" value={t.stages} options={c.stages} onChange={(stages) => onChange({ ...t, stages })} className="w-full" /></Part></>}
      {t.kind === "overdue" && <Part title="Late by"><Days label="Days late" value={t.days} min={0} onChange={(days) => onChange({ ...t, days })} /></Part>}
      {time}
      {t.kind === "clock" && <><Part title="For"><Select label="For whom" value={t.of} options={MAIN} title={(m) => ({ person: "People", company: "Companies", deal: "Deals" })[m]} onChange={(m) => onChange({ ...t, of: m, filter: undefined })} className="w-full" /></Part></>}
      {"filter" in t || t.kind === "happening" || t.kind === "clock" || t.kind === "date" || t.kind === "hook" ? <Rule title={t.kind === "clock" ? "Who match" : "Only if"} of={of} value={"filter" in t ? t.filter : undefined} choices={c} onChange={(filter) => onChange({ ...t, filter } as Trigger, "filter")} /> : null}
      {t.kind === "happening" && one?.endsWith(".added") && <Check label="Also for those an import brings in" note="Off, so a large import doesn’t start it for everyone." on={t.imports === true} onChange={(v) => onChange({ ...t, imports: v || undefined })} />}
    </>
  );
}

// Fields to fill in

function ValueBox({ field: f, value, holes: l, choices: c, onChange }: { field: Column; value: unknown; holes: Hole[]; choices: Choices; onChange: (v: Value) => void }) {
  const text = typeof value === "string" ? value : typeof value === "number" ? String(value) : "", options = (f.choices ?? []).map((x) => ({ id: x.value, title: x.label, color: x.color }));
  switch (f.type) {
    case "choice": return <Part title={f.label}><Combobox label={f.label} value={text || null} options={options} onChange={(v) => onChange(v)} className="w-full" /></Part>;
    case "choices": return <Part title={f.label}><MultiCombobox label={f.label} value={Array.isArray(value) ? (value as string[]) : []} options={options} onChange={(v) => onChange(v)} className="w-full" /></Part>;
    case "member": return <Part title={f.label}><Combobox label={f.label} value={text || null} options={c.members} onChange={(v) => onChange(v)} className="w-full" /></Part>;
    case "yes": return <Part title={f.label}><Select label={f.label} value={value === false ? "no" : "yes"} options={["yes", "no"] as const} title={(v) => (v === "yes" ? "Yes" : "No")} onChange={(v) => onChange(v === "yes")} className="w-full" /></Part>;
    case "date": case "time": return <Part title={f.label}><DateField label={f.label} value={text.slice(0, 10) || null} onChange={(v) => onChange(v ?? "")} quick="future" className="w-full" /></Part>;
    case "number": case "money": case "rating": return <Part title={f.label}><Field label={f.label} inputMode="decimal" value={text} onChange={onChange} /></Part>;
    default: return <Words title={f.label} value={text} onChange={onChange} holes={l} long={f.type === "long"} />;
  }
}
function Values({ of, values, holes: l, choices: c, add, onChange }: { of: Main; values: Record<string, unknown>; holes: Hole[]; choices: Choices; add: string; onChange: (v: Record<string, Value>, tag?: string) => void }) {
  const open = c.fields[of].filter((f) => !f.fixed && f.type !== "record" && f.type !== "place"), keys = Object.keys(values), now = values as Record<string, Value>, first = (f: Column): Value => (f.type === "yes" ? true : f.type === "choices" ? [] : "");
  return (
    <div className="flex flex-col gap-4">
      {keys.map((k) => { const f = open.find((x) => x.key === k), drop = <IconButton name="xmark" title={`Take out ${f?.label ?? "this field"}`} kind="ghost" onClick={() => { const { [k]: _, ...rest } = now; onChange(rest); }} />; return <div key={k} className="flex items-start gap-1"><div className="min-w-0 flex-1">{f ? <ValueBox field={f} value={values[k]} holes={l} choices={c} onChange={(v) => onChange({ ...now, [k]: v }, k)} /> : <p className="text-amber">{c.names[k] ?? "This field"} can’t be changed here.</p>}</div>{drop}</div>; })}
      <Combobox label={add} placeholder={add} value={null} options={open.length ? open.filter((f) => !keys.includes(f.key)).map((f) => ({ id: f.key, title: f.label })) : undefined} onChange={(k) => { const f = open.find((x) => x.key === k); if (f) onChange({ ...now, [f.key]: first(f) }); }} className="w-full" />
    </div>
  );
}
function Pairs({ data, holes: l, onChange }: { data: Record<string, string>; holes: Hole[]; onChange: (d: Record<string, string>, tag?: string) => void }) {
  const [rows, setRows] = useState(() => Object.entries(data)), put = (next: [string, string][], tag?: string) => { setRows(next); onChange(Object.fromEntries(next.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v])), tag); };
  return <div className="flex flex-col gap-3">{rows.map(([k, v], n) => <div key={n} className="flex items-start gap-1 rounded-control border border-line-2 p-2"><div className="flex min-w-0 flex-1 flex-col gap-2"><Field label="Name" placeholder="Name" value={k} maxLength={100} onChange={(x) => put(rows.map((r, i) => (i === n ? [x, v] : r)), `k${n}`)} /><Words title="Value" value={v} max={2000} holes={l} onChange={(x) => put(rows.map((r, i) => (i === n ? [k, x] : r)), `v${n}`)} /></div><IconButton name="xmark" title="Take it out" kind="ghost" onClick={() => put(rows.filter((_, i) => i !== n))} /></div>)}<Button size="small" icon="plus" className="self-start" disabled={rows.length >= 50} onClick={() => setRows([...rows, ["", ""]])}>Add a value</Button></div>;
}
function Again({ step: s, onChange }: { step: Extract<Step, { kind: "test" }>; onChange: (s: Step) => void }) {
  const { team } = useApp(), { data } = useData("runs.list", { team, limit: 100 }), options = data?.filter((r) => r.place === "cloud" && r.status === "finished").map((r) => ({ id: r.uuid, title: r.host, note: showDate(r.date) }));
  return <><Part title="Run this test again" note="It uses the same website, people and questions."><Combobox label="Which test" placeholder="Choose a test" value={s.like ?? null} options={options} shown={s.like && !options?.some((o) => o.id === s.like) ? { id: s.like, title: "An earlier test" } : undefined} onChange={(v) => onChange({ ...s, like: v ?? undefined })} className="w-full" /></Part>
    <Part title="Spend at most" note="For each test it starts. It uses the team’s credit."><NumberField label="Most it may cost, in dollars" prefix="$" value={(s.limit ?? 5 * DOLLAR) / DOLLAR} onChange={(n) => onChange({ ...s, limit: Math.round(n * DOLLAR) })} min={0.1} max={500} /></Part></>;
}

/** The settings of one step. `tag` keeps typing in one place as one undo. */
export function StepSettings({ graph: g, step: s, data, choices: c, onChange }: { graph: Graph; step: Step; data: Auto; choices: Choices; onChange: (s: Step, tag?: string) => void }) {
  const l = holes(g.trigger, c), said = (at: string) => `${s.id} ${at}`;
  switch (s.kind) {
    case "wait": return <Part title="Wait for"><span className="flex gap-2"><NumberField label="How long" value={s.amount} onChange={(n) => onChange({ ...s, amount: Math.max(1, Math.round(n)) })} min={1} max={s.unit === "days" ? 365 : s.unit === "hours" ? 8760 : 10_000} /><Select label="Unit" value={s.unit} options={["minutes", "hours", "days"] as const} title={(u) => (s.amount === 1 ? u.slice(0, -1) : u)} onChange={(unit) => onChange({ ...s, unit })} className="w-28" /></span></Part>;
    case "until": { const days = s.days ?? []; return <><Segmented label="What to wait for" value={s.on === undefined ? "week" : "day"} options={[{ id: "week", title: "Days of the week" }, { id: "day", title: "One date" }]} onChange={(v) => onChange(v === "day" ? { ...s, days: undefined, on: "" } : { ...s, on: undefined, days: [1, 2, 3, 4, 5] })} />
      {s.on !== undefined ? <Part title="On" note="People who get here later go straight on."><DateField label="On" value={s.on || null} onChange={(v) => onChange({ ...s, on: v ?? "" })} quick="future" className="w-full" /></Part> : <Part title="The next" note={!days.length ? "Any day." : undefined}><div className="grid grid-cols-2">{[1, 2, 3, 4, 5, 6, 0].map((n) => <Check key={n} label={DAYS[n]!} on={days.includes(n)} onChange={(on) => onChange({ ...s, days: on ? [...days, n].sort() : days.filter((x) => x !== n) })} />)}</div></Part>}
      <Part title="At" note={`In ${g.zone.split("/").at(-1)!.replaceAll("_", " ")} time.`}><TimeField label="At what time" value={s.time} onChange={(v) => v && onChange({ ...s, time: v })} className="w-full" /></Part></>; }
    case "hear": { const d = c.details(s.what); return <><Part title="Until this happens"><Combobox label="Until this happens" value={s.what ?? null} options={s.what && !HEARS.some((h) => h.id === s.what) ? [...HEARS, { id: s.what, title: `They ${DID[s.what]}` }] : HEARS} onChange={(v) => onChange({ ...s, what: (v ?? undefined) as typeof s.what, detail: undefined })} className="w-full" /></Part>
      {d && <Part title={`Which ${d.word}`}><Combobox label={`Which ${d.word}`} clearable placeholder="Any" value={s.detail ?? null} options={d.options} shown={s.detail ? { id: s.detail, title: c.names[s.detail] ?? data.names[s.detail] ?? "One that isn’t there now" } : undefined} onChange={(v) => onChange({ ...s, detail: v ?? undefined })} className="w-full" /></Part>}
      <Part title="For at most" note="When the time runs out, they go the other way."><Days label="Most days to wait" value={s.days < 1 ? 1 : s.days} onChange={(days) => onChange({ ...s, days })} /></Part></>; }
    case "check": return <><Rule of="person" value={s.filter} choices={c} onChange={(filter) => onChange({ ...s, filter }, said("filter"))} /><p className="text-meta text-fg-2">Those who match go to Yes, the others to No.</p></>;
    case "split": { const total = s.parts.reduce((n, p) => n + p.share, 0); return <><Part title="Parts" note="Each person goes one way, by chance."><div className="flex flex-col gap-2">{s.parts.map((p, n) => <span key={n} className="flex items-center gap-2"><span className="w-12">Part {n + 1}</span><NumberField label={`Part ${n + 1}, percent`} value={p.share} onChange={(x) => { const share = Math.round(x); onChange({ ...s, parts: s.parts.map((q, i) => (i === n ? { ...q, share } : s.parts.length === 2 ? { ...q, share: 100 - share } : q)) }); }} min={1} max={99} className="!w-16" />%{s.parts.length > 2 && p.next === null && <IconButton name="xmark" title={`Take out part ${n + 1}`} kind="ghost" onClick={() => onChange({ ...s, parts: s.parts.filter((_, i) => i !== n) })} />}</span>)}</div></Part>
      {total !== 100 && <p className="text-amber">Together they are {total}%. Make it 100%.</p>}{s.parts.length < 5 && <Button size="small" icon="plus" className="self-start" onClick={() => { const n = s.parts.length + 1, even = Math.floor(100 / n); onChange({ ...s, parts: [...s.parts, { share: 0, next: null }].map((p, i) => ({ ...p, share: i ? even : 100 - even * (n - 1) })) }); }}>Add a part</Button>}</>; }
    case "email": return (
      <><Words title="Subject" value={s.subject} onChange={(subject) => onChange({ ...s, subject }, said("subject"))} holes={l} />
        <EmailBody step={s} href={`/app/automations/${data.id}?email=${s.id}`} holes={l} onChange={(p) => onChange({ ...s, ...p }, said("body"))} />
        <Part title="From">{c.from?.length === 0 ? <p className="text-fg-2">There is no sending address yet.</p> : <Combobox label="From" clearable placeholder="The team’s first address" value={s.from ?? null} options={c.from} shown={s.from ? (c.from?.find((x) => x.id === s.from) ?? { id: s.from, title: s.from }) : undefined} onChange={(v) => onChange({ ...s, from: v ?? undefined })} className="w-full" />}</Part>
        <Part title="Topic" note="People who turned this topic off don’t get it."><Combobox label="Topic" clearable placeholder="No topic" value={s.topic ?? null} options={c.topics} onChange={(v) => onChange({ ...s, topic: v ?? undefined })} className="w-full" /></Part>
        <p className="text-fg-2">People who haven’t agreed to email skip this step.</p></>);
    case "segment": return <><Segmented label="In or out" value={s.put} options={[{ id: "in", title: "Add to" }, { id: "out", title: "Take out of" }]} onChange={(put) => onChange({ ...s, put })} /><Part title="Segment"><Combobox label="Segment" value={s.segment ?? null} options={c.segments} onChange={(v) => onChange({ ...s, segment: v ?? undefined })} className="w-full" /></Part></>;
    case "task": return <><Words title="Task" value={s.title} placeholder="Call {{name|this person}}" onChange={(title) => onChange({ ...s, title }, said("title"))} holes={l} /><Words title="Notes" long value={s.body ?? ""} onChange={(body) => onChange({ ...s, body: body || undefined }, said("body"))} holes={l} /><Who title="For" value={s.for} choices={c} onChange={(v) => onChange({ ...s, for: v })} />
      <div className="flex flex-col gap-1.5"><Check label="Has a due date" on={s.days !== undefined} onChange={(v) => onChange({ ...s, days: v ? 1 : undefined })} />{s.days !== undefined && <span className="pl-6.5"><Days label="Due after this many days" min={0} value={s.days} after="days later" onChange={(days) => onChange({ ...s, days })} /></span>}</div></>;
    case "note": return <><Words title="Title" value={s.title} onChange={(title) => onChange({ ...s, title }, said("title"))} holes={l} /><Words title="Note" long value={s.body ?? ""} onChange={(body) => onChange({ ...s, body: body || undefined }, said("body"))} holes={l} /></>;
    case "tell": return <><Who title="Who" value={s.for} choices={c} onChange={(v) => onChange({ ...s, for: v })} /><Words title="What to say" value={s.title} placeholder="{{name|Someone}} wants a call" onChange={(title) => onChange({ ...s, title }, said("title"))} holes={l} note="They get this by email." /><Words title="More" long value={s.body ?? ""} onChange={(body) => onChange({ ...s, body: body || undefined }, said("body"))} holes={l} /></>;
    case "add": case "change": return <><Part title={s.kind === "add" ? "Add a" : "On the"}><Select label={s.kind === "add" ? "What to add" : "Whose field"} value={s.what} options={MAIN} title={(m) => ({ person: "Person", company: "Company", deal: "Deal" })[m]} onChange={(what) => onChange({ ...s, what, values: {} })} className="w-full" /></Part><Values key={`${s.id} ${s.what}`} of={s.what} values={s.values} holes={l} choices={c} add={s.kind === "add" ? "Fill in a field" : "Choose a field"} onChange={(values, at) => onChange({ ...s, values }, at && said(at))} /></>;
    case "move": return <Part title="To this stage" note="It moves the deal that started this, or else the person’s newest open deal."><Combobox label="Stage" value={s.stage ?? null} options={c.stages} onChange={(v) => onChange({ ...s, stage: v ?? undefined })} className="w-full" /></Part>;
    case "call": return <><Words title="Address" value={s.url} placeholder="https://" max={2000} onChange={(url) => onChange({ ...s, url }, said("url"))} holes={l} note="A public https address. Fields can only stand after a question mark." /><Part title="What it sends"><Pairs key={s.id} data={s.data} holes={l} onChange={(d, at) => onChange({ ...s, data: d }, at && said(at))} /></Part></>;
    case "test": return <Again step={s} onChange={(x) => onChange(x)} />;
    case "stop": return <p className="text-fg-2">Everyone who gets here is done.</p>;
  }
}
/** The address of a hook and the key messages are signed with. They can be copied while the automation is on too. */
export function Keys({ kind, data }: { kind: string; data: Auto }) {
  if (kind === "hook") return <Part title="Its address" note="The other app sends JSON here with POST. Put the person’s email address in it as “email”. Anyone with this address can start it, so keep it to yourself.">{data.door ? <div className="flex flex-col items-start gap-2"><code className="w-full break-all rounded-chip bg-hover px-2 py-1.5 font-mono text-code">{data.door}</code><Copy text={data.door} label="Copy the address" /></div> : <p className="text-fg-2">The address shows here once this is saved.</p>}</Part>;
  return kind === "call" && data.secret ? <Part title="Signing key" note="The other app can check with it that a message is really from climbOS."><Copy text={data.secret} label="Copy the key" /></Part> : null;
}
/** What has to be fixed in this step, above its settings. */
export const Fixes = ({ list }: { list: Problem[] }) => list.length ? <ul role="status" className="flex flex-col gap-1 rounded-control bg-amber-soft px-3 py-2.5 text-amber">{list.map((p) => <li key={p.text} className="flex gap-2"><Icon name="triangle-exclamation" size={12} className="mt-1" />{p.text}</li>)}</ul> : null;
