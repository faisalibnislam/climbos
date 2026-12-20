"use client";
// One person, company, deal, task or note: as a page, and as a panel beside a list.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import type { Kind, Money, Query, Ref, Value } from "@climbos/crm";
import { call, refresh, useAct, useData } from "@/lib/call";
import { day, plural } from "@/lib/format";
import { iso, nearDay } from "@/lib/dates";
import { coins } from "@/lib/values";
import { Button, ButtonLink, Card, Confirm, cx, Empty, Field, Icon, IconButton, Notice, Select, Sheet, TextArea, useNarrow, Waiting, type Choice } from "@/ui/kit";
import { dotColor } from "@/ui/combobox";
import { useLookup } from "@/ui/lookup";
import { Peek, usePeek } from "@/ui/peek";
import { FieldList, RecordHeader } from "@/ui/record";
import { Failed } from "@/ui/states";
import { toast, undoable } from "@/ui/toast";
import { manages, useApp } from "../app";
import { binAll, changeOne, crmChanged, exportAll, isLost, isWon, saveEdits, THINGS, useFields, usePages, type Item } from "./data";
import { Composer, Timeline } from "./history";
import { EmailCheckSheet, useEmailChecks } from "../email-check";
import { ConsentTag, Connected } from "./list";
import { NewRecord, type NewStart } from "./new";

const SHOWN: Record<Kind, string[]> = { person: ["firstName", "lastName", "jobTitle", "company", "emails", "phones", "linkedin"], company: ["website", "address", "revenue", "linkedin"], deal: ["amount", "closeDate", "stage", "company", "person"], task: ["due", "owner", "status"], note: ["title"] };
const one = (kind: string): kind is Kind => kind in THINGS;
/** A day a task is due and whether it's late. */
export const dueOf = (due: Value | undefined) => { if (!due) return null; const d = iso(new Date(String(due))), today = iso(new Date()); return { day: d, late: d < today, text: d < today ? `${plural(Math.round((Date.parse(today) - Date.parse(d)) / 86_400_000), "day")} late` : nearDay(d) }; };
const site = (v: Value | undefined) => String(v ?? "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/.*$/, "");

function useRecord(kind: Kind, id: string) {
  const { team } = useApp(), { data, error } = useData("crm.get", { team, kind, id }, 60_000), { fields } = useFields(team, kind);
  const again = () => refresh("crm.get");
  const edit = async (key: string, value: Value) => { const f = fields.find((x) => x.key === key); await changeOne(team, kind, data!.item, f ?? { key, label: key }, value); };
  const rename = async (t: string) => { const [first, ...rest] = t.split(/\s+/); await saveEdits(team, kind, kind === "person" ? [{ id, key: "firstName", value: first! }, { id, key: "lastName", value: rest.join(" ") }] : [{ id, key: kind === "task" || kind === "note" ? "title" : "name", value: t }]); };
  return { team, item: data?.item as Item | undefined, consent: data?.consent ?? [], fields, error, again, edit, rename };
}
type Rec = ReturnType<typeof useRecord>;

/** Moving a deal, with a reason when it's lost and a hand with the invoice when it's won. */
export function useMove(stages: { value: string; label: string }[]) {
  const { team } = useApp(), router = useRouter(), [lost, setLost] = useState<{ id: string; title: string } | null>(null), [why, setWhy] = useState(""), { busy, error, act } = useAct();
  const move = async (deal: { id: string; title: string }, to: string) => {
    const s = stages.find((x) => x.value === to), r = await saveEdits(team, "deal", [{ id: deal.id, key: "stage", value: to }]), undo = async () => { await call("crm.undo", { team, kind: "deal", undo: r.undo }); crmChanged(); };
    if (isWon(to, s?.label)) toast({ text: `${deal.title} is won.`, action: { title: "Make an invoice", onClick: () => router.push(`/app/invoices?new=${deal.id}`) } });
    else undoable({ text: `Moved ${deal.title} to ${s?.label ?? to}.`, undo });
    if (isLost(to, s?.label)) { setWhy(""); setLost(deal); }
  };
  const sheet = <Sheet open={Boolean(lost)} title="Why was it lost?" onClose={() => setLost(null)} onSubmit={() => act(async () => { const t = why.trim(); if (t) { await call("crm.create", { team, kind: "note", list: [{ values: { title: "Why it was lost", body: t }, about: [{ kind: "deal", id: lost!.id }] }] }); crmChanged(); } setLost(null); })} footer={<><Button onClick={() => setLost(null)}>Skip</Button><Button type="submit" kind="primary" disabled={busy || !why.trim()}>Save reason</Button></>}>{error && <Notice text={error} />}<TextArea label="Why was it lost?" placeholder="Too expensive, chose someone else, no answer…" value={why} onChange={setWhy} rows={3} maxLength={2000} /></Sheet>;
  return { move, sheet };
}

function Head({ r, kind, compact, onGone }: { r: Rec; kind: Kind; compact?: boolean; onGone: () => void }) {
  const { role } = useApp(), router = useRouter(), item = r.item!, { act, error } = useAct(), [adds, setAdds] = useState<{ kind: "person" | "deal"; start: NewStart } | null>(null), [erases, setErases] = useState(false), stages = r.fields.find((f) => f.key === "stage")?.choices ?? [], mover = useMove(stages), won = stages.find((s) => isWon(s.value, s.label)), lost = stages.find((s) => isLost(s.value, s.label)), stage = item.values.stage as string | undefined, company = item.values.company as Ref | null | undefined, me: Ref = { kind, id: item.id, title: item.title };
  const line = kind === "person" ? <>{item.values.jobTitle ? String(item.values.jobTitle) : ""}{item.values.jobTitle && company ? " at " : ""}{company && <Link href={`/app/companies/${company.id}`} className="text-sage hover:underline">{company.title}</Link>}</> : kind === "company" ? (item.values.address ? [(item.values.address as { city?: string }).city, (item.values.address as { country?: string }).country].filter(Boolean).join(", ") : null) : kind === "deal" ? <>{company && <Link href={`/app/companies/${company.id}`} className="text-sage hover:underline">{company.title}</Link>}{item.values.amount ? <>{company ? " · " : ""}{coins(item.values.amount as Money)}</> : null}{item.values.closeDate ? ` · Closes ${nearDay(String(item.values.closeDate))}` : ""}</> : null;
  const bin = () => void act(async () => { await binAll(r.team, kind, [item]); onGone(); });
  const menu: Choice[] = [
    kind === "company" ? { title: "New person", icon: "user", onClick: () => setAdds({ kind: "person", start: { company: me } }) } : null,
    kind === "deal" && lost && stage !== lost.value ? { title: "Mark as lost…", icon: "circle-xmark", onClick: () => void act(() => mover.move(item, lost.value)) } : null,
    kind === "person" && (item.values.emails as string[] | undefined)?.length ? { title: "They replied", icon: "envelope", onClick: () => void act(async () => { await call("crm.replied", { team: r.team, id: item.id }); refresh("happenings.list"); toast({ text: "Added to their history. The automations they’re in stop." }); }) } : null,
    kind === "person" || kind === "company" ? { title: "Merge with…", icon: "code-branch", onClick: () => router.push(`/app/duplicates?kind=${kind}&ids=${item.id}`) } : null,
    kind === "person" ? { title: "Export what we hold", icon: "download", onClick: () => void act(() => exportAll(r.team, kind, r.fields.map((f) => f.key), { ids: [item.id] })) } : null,
    { title: "Move to the bin", icon: "trash", onClick: bin }, kind === "person" && manages(role) ? { title: "Erase for good…", icon: "trash", danger: true, onClick: () => setErases(true) } : null,
  ];
  const primary = kind === "person" || kind === "company" ? { title: "New deal", icon: "plus" as const, onClick: () => setAdds({ kind: "deal", start: kind === "person" ? { person: me, company: company ?? null } : { company: me } }) } : kind === "deal" && won ? stage === won.value ? { title: "Make an invoice", onClick: () => router.push(`/app/invoices?new=${item.id}`) } : lost && stage === lost.value ? { title: "Open again", onClick: () => void act(() => mover.move(item, stages[0]!.value)) } : { title: "Mark as won", onClick: () => void act(() => mover.move(item, won.value)) } : undefined;
  return (
    <>
      <RecordHeader kind={kind} item={item} fields={r.fields} compact={compact} line={line} status={kind === "person" && r.consent[0] ? <ConsentTag {...r.consent[0]} /> : null} primary={primary} menu={menu} onRename={r.rename} onEdit={r.edit} />
      {error && <Notice text={error} />}{mover.sheet}
      <NewRecord kind={adds?.kind ?? null} start={adds?.start} onClose={() => setAdds(null)} />
      <Confirm open={erases} title={`Erase ${item.title} for good?`} text="This person’s record, history, form answers and email results are erased from climbOS and the customer list. The address stays on the stop list so it isn’t emailed again. This can’t be undone." actions={[{ title: "Erase for good", danger: true, onClick: () => { setErases(false); void act(async () => { await call("crm.erase", { team: r.team, kind, ids: [item.id] }); crmChanged(); toast({ text: `${item.title} was erased.` }); onGone(); }); } }]} onClose={() => setErases(false)} />
    </>
  );
}

export function Stages({ value, stages, onMove }: { value: string; stages: { value: string; label: string; color?: string }[]; onMove: (v: string) => void }) {
  const at = stages.findIndex((s) => s.value === value);
  return <div role="radiogroup" aria-label="Stage" className="flex gap-1 overflow-x-auto" onKeyDown={(e) => { const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!by) return; e.preventDefault(); const all = [...e.currentTarget.querySelectorAll("button")], n = all.indexOf(document.activeElement as HTMLButtonElement); all[Math.min(all.length - 1, Math.max(0, n + by))]?.focus(); }}>{stages.map((s, n) => <button key={s.value} ref={(el) => { if (n === at) el?.scrollIntoView({ block: "nearest", inline: "nearest" }); }} type="button" role="radio" aria-checked={n === at} tabIndex={n === Math.max(at, 0) ? 0 : -1} onClick={() => { if (n !== at) onMove(s.value); }} className={cx("flex h-8 min-w-24 flex-1 items-center justify-center rounded-chip px-3 whitespace-nowrap", n === at ? "font-medium text-white" : n < at ? "bg-press" : "bg-hover text-fg-2 hover:bg-press")} style={n === at ? { background: `color-mix(in oklab, ${dotColor(s.color ?? "gray")} 80%, black)` } : undefined}>{s.label}</button>)}</div>;
}

function EmailCard({ r }: { r: Rec }) {
  const { role, team } = useApp(), [asks, setAsks] = useState<"stop" | "agree" | "check" | null>(null), checks = useEmailChecks(), [how, setHow] = useState<"In person or by phone" | "By email" | "On a paper or event form" | "Another way">("In person or by phone"), [note, setNote] = useState(""), { busy, error, act } = useAct(), c = r.consent[0], item = r.item!, emails = r.consent.map((x) => x.email);
  if (!c) return null;
  const set = (state: "agreed" | "stopped", source: string) => act(async () => { await call("consent.set", { team, emails, state, source, person: item.id }); refresh("crm.get", "consent.get", "happenings.list"); setAsks(null); setNote(""); });
  return (
    <Card title="Email" action={<ConsentTag {...c} />}>
      <div className="flex flex-col gap-2 p-4">
        {error && !asks && <Notice text={error} />}
        <p className="text-fg-2">{c.dead ? (c.dead === "bounced" ? "This address doesn’t take email any more." : "They marked an email as spam, so nothing more is sent.") : c.state === "agreed" ? `Agreed on ${day(c.at!)}. ${c.source}` : c.state === "stopped" ? `Stopped on ${day(c.at!)}. Only ${item.title} can start emails again, from the link in an old email.` : `Hasn’t agreed to marketing email.${c.source ? ` ${c.source}.` : ""}`}</p>
        {c.state === "unknown" && manages(role) && <Button className="self-start" onClick={() => setAsks("agree")}>Record that they agreed…</Button>}{c.state === "agreed" && <Button className="self-start" onClick={() => setAsks("stop")}>Stop emails</Button>}
        {checks && <Button kind="ghost" className="self-start" onClick={() => setAsks("check")}>Check the address…</Button>}
      </div>{asks === "check" && <EmailCheckSheet name={item.title} find={async () => emails} onClose={() => setAsks(null)} />}
      <Confirm open={asks === "stop"} title={`Stop emails to ${item.title}?`} text={`Campaigns and automations won’t email this person again. Only ${item.title} can start them again, from the link in an old email.`} actions={[{ title: "Stop emails", danger: true, onClick: () => void set("stopped", "Stopped by a teammate") }]} onClose={() => setAsks(null)} />
      <Sheet open={asks === "agree"} title="Record that they agreed" onClose={() => setAsks(null)} onSubmit={() => { if (note.trim()) void set("agreed", `${how}: ${note.trim()}`); }} footer={<><Button onClick={() => setAsks(null)}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || !note.trim()}>Record agreement</Button></>}><div className="flex flex-col gap-3">{error && <Notice text={error} />}<Select label="How did they agree?" value={how} options={["In person or by phone", "By email", "On a paper or event form", "Another way"] as const} title={(x) => x} onChange={setHow} /><Field label="What happened" placeholder="Signed the list at our June event" value={note} onChange={setNote} maxLength={150} /><p className="text-fg-2">This is written into the history with your name.</p></div></Sheet>
    </Card>
  );
}

/** Up to five records that belong to this one. */
function Related({ title, kind, query, row, onAdd, all }: { title: string; kind: Kind; query: Query; row: (i: Item) => ReactNode; onAdd?: () => void; all?: string }) {
  const { team } = useApp(), p = usePages(team, kind, query, 6), { open } = useLookup(), list = p.items?.slice(0, 5);
  return (
    <Card title={`${title}${p.total ? ` · ${p.total.toLocaleString()}` : ""}`} action={onAdd && <IconButton name="plus" title={`New ${THINGS[kind].one}`} kind="ghost" onClick={onAdd} />}>
      {p.error && !list ? <div className="p-3"><Failed text={p.error.message} onAgain={p.again} /></div> : !list ? <Waiting text={`Loading ${THINGS[kind].many}`} className="!py-4" /> : !list.length ? <p className="px-4 py-3 text-fg-2">None yet</p>
        : <ul className="divide-y divide-line">{list.map((i) => <li key={i.id}><button type="button" onClick={() => open(kind, i.id)} className="flex min-h-9 w-full items-center gap-2 px-4 py-1.5 text-left hover:bg-hover">{row(i)}</button></li>)}</ul>}
      {(p.total ?? 0) > 5 && all && <div className="border-t border-line px-4 py-2"><Link href={all} className="text-sage hover:underline">See all</Link></div>}
    </Card>
  );
}
const of = (field: string, id: string): Query => ({ filter: { match: "all", rules: [{ field, op: "any", value: [id] }] } });
const DealRow = ({ i }: { i: Item }) => <><span className="min-w-0 flex-1 truncate">{i.title}</span>{i.values.amount ? <span className="tabular-nums text-fg-2">{coins(i.values.amount as Money)}</span> : null}</>;
const TaskRow = ({ i }: { i: Item }) => { const d = dueOf(i.values.due), done = i.values.status === "DONE"; return <><Icon name={done ? "circle-check" : "circle"} size={13} className={done ? "text-sage" : "text-fg-3"} /><span className={cx("min-w-0 flex-1 truncate", done && "text-fg-2 line-through")}>{i.title}</span>{d && !done && <span className={cx("text-meta", d.late ? "text-amber" : "text-fg-2")}>{d.text}</span>}</>; };
function RelatedTo({ kind, item }: { kind: "person" | "company" | "deal"; item: Item }) {
  const { team } = useApp(), [adds, setAdds] = useState<{ kind: "person" | "deal"; start: NewStart } | null>(null), company = item.values.company as Ref | null | undefined, person = item.values.person as Ref | null | undefined, { open } = useLookup(), me: Ref = { kind, id: item.id, title: item.title }, host = kind === "company" ? site(item.values.website) : "";
  const { data: runs } = useData("runs.list", host ? { team } : null), test = runs?.find((r) => r.host.replace(/^www\./, "") === host);
  const ref = (x: Ref | null | undefined, title: string) => <Card title={title}>{x ? <button type="button" onClick={() => open(x.kind, x.id)} className="flex min-h-9 w-full items-center gap-2 px-4 py-1.5 text-left hover:bg-hover">{x.title}</button> : <p className="px-4 py-3 text-fg-2">None yet</p>}</Card>;
  return (
    <div className="flex flex-col gap-4">
      {kind === "company" && <Related title="People" kind="person" query={of("company", item.id)} row={(i) => <><span className="min-w-0 flex-1 truncate">{i.title}</span><span className="truncate text-fg-2">{String(i.values.jobTitle ?? "")}</span></>} onAdd={() => setAdds({ kind: "person", start: { company: me } })} />}
      {kind !== "company" && ref(company, "Company")}{kind === "deal" && ref(person, "Person")}
      {kind !== "deal" && <Related title="Deals" kind="deal" query={of(kind, item.id)} row={(i) => <DealRow i={i} />} onAdd={() => setAdds({ kind: "deal", start: kind === "person" ? { person: me, company: company ?? null } : { company: me } })} />}
      <Related title="Tasks" kind="task" query={{ filter: { match: "all", rules: [] }, about: item.id }} row={(i) => <TaskRow i={i} />} all="/app/tasks" />
      {host && <Card title="Website"><div className="flex flex-col items-start gap-2 p-4">{test ? <Link href={`/app/tests/${test.uuid}`} className="text-sage hover:underline">Last tested {day(test.date)}</Link> : <p className="text-fg-2">No test of {host} yet.</p>}<ButtonLink href={`/app/tests/new?address=${encodeURIComponent(host)}`}>Test this website</ButtonLink></div></Card>}
      <NewRecord kind={adds?.kind ?? null} start={adds?.start} onClose={() => setAdds(null)} />
    </div>
  );
}

const Missing = ({ kind, text }: { kind: Kind; text: string }) => <Empty icon="lock" title={`This ${THINGS[kind].one} isn’t here`} text={text}><ButtonLink href={`/app/bin?kind=${kind}`}>Look in the bin</ButtonLink><ButtonLink kind="primary" href={THINGS[kind].path}>Back to {THINGS[kind].title}</ButtonLink></Empty>;
export const RecordPage = ({ kind, id }: { kind: "person" | "company" | "deal"; id: string }) => <Connected><Page key={id} kind={kind} id={id} /></Connected>;
function Page({ kind, id }: { kind: "person" | "company" | "deal"; id: string }) {
  const r = useRecord(kind, id), router = useRouter(), narrow = useNarrow(1024), tight = useNarrow(1280), [tab, setTab] = useState<"history" | "details" | "related">("history"), { role } = useApp(), mover = useMove(r.fields.find((f) => f.key === "stage")?.choices ?? []), { act, error } = useAct(), { peek, close } = usePeek();
  if (!r.item) return r.error ? r.error.code === "not_found" ? <Missing kind={kind} text="It may have been merged or deleted." /> : <div className="p-gutter"><Failed text={r.error.message} onAgain={r.again} /></div> : <Waiting text={`Loading this ${THINGS[kind].one}`} />;
  const details = <div className="flex flex-col gap-4"><Card title="Details"><div className="p-4"><FieldList item={r.item} fields={r.fields.filter((f) => f.key !== "owner")} shown={SHOWN[kind]} onEdit={r.edit}>{manages(role) && <Link href="/app/settings/fields" className="text-meta text-sage hover:underline">Edit fields</Link>}</FieldList></div></Card>{kind === "person" && <EmailCard r={r} />}</div>, related = <RelatedTo kind={kind} item={r.item} />, stages = r.fields.find((f) => f.key === "stage")?.choices;
  const history = <div className="flex flex-col gap-4"><Composer about={{ kind, id }} /><Timeline kind={kind} id={id} /></div>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex flex-col gap-4 px-gutter py-4">
        <Link href={THINGS[kind].path} className="flex items-center gap-1 self-start rounded-tiny text-meta text-fg-2 hover:text-fg"><Icon name="chevron-left" size={9} />{THINGS[kind].title}</Link>
        <Head r={r} kind={kind} onGone={() => router.push(THINGS[kind].path)} />
        {kind === "deal" && stages && <Stages value={String(r.item.values.stage ?? "")} stages={stages} onMove={(v) => void act(() => mover.move(r.item!, v))} />}{mover.sheet}{error && <Notice text={error} />}
        {narrow ? <><div role="tablist" className="flex gap-4 border-b border-line-2">{(["history", "details", "related"] as const).map((t) => <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cx("-mb-px h-9 border-b-2 capitalize", tab === t ? "border-fg font-medium" : "border-transparent text-fg-2")}>{t}</button>)}</div>{tab === "history" ? history : tab === "details" ? details : related}</>
          : <div className={cx("grid items-start gap-5", tight ? "grid-cols-[320px_minmax(0,1fr)]" : "grid-cols-[320px_minmax(0,1fr)_320px]")}><div className="flex flex-col gap-4">{details}{tight && related}</div>{history}{!tight && related}</div>}
      </div>
      {peek && <RecordPeek kind={peek.kind as Kind} id={peek.id} onClose={close} />}
    </div>
  );
}

export function RecordPeek({ kind, id, onClose, ...p }: { kind: Kind; id: string; onClose: () => void; onPrev?: () => void; onNext?: () => void; place?: string }) {
  return one(kind) ? <PeekInside key={`${kind}:${id}`} kind={kind} id={id} onClose={onClose} {...p} /> : null;
}
function PeekInside({ kind, id, onClose, ...p }: { kind: Kind; id: string; onClose: () => void; onPrev?: () => void; onNext?: () => void; place?: string }) {
  const r = useRecord(kind, id), full = kind === "person" || kind === "company" || kind === "deal", { open } = useLookup(), done = r.fields.find((f) => f.key === "status")?.choices?.find((c) => c.value === "DONE"), is = r.item?.values.status === "DONE", { act, error } = useAct(), body = r.fields.find((f) => f.key === "body");
  return (
    <Peek open onClose={onClose} title={r.item?.title ?? THINGS[kind].one} href={full ? `${THINGS[kind].path}/${id}` : undefined} {...p}>
      {!r.item ? r.error ? <div className="p-4"><Failed text={r.error.message} onAgain={r.again} /></div> : <Waiting text={`Loading this ${THINGS[kind].one}`} /> :
        <div className="flex flex-col gap-4 p-4">
          <Head r={r} kind={kind} compact onGone={onClose} />{error && <Notice text={error} />}
          {kind === "task" && done && <Button className="self-start" icon={is ? "rotate-left" : "check"} onClick={() => void act(() => changeOne(r.team, "task", r.item!, { key: "status", label: "Status" }, is ? "TODO" : "DONE"))}>{is ? "Open again" : "Mark as done"}</Button>}
          {r.item.about.length > 0 && <div className="flex flex-wrap items-center gap-2"><span className="text-fg-2">About</span>{r.item.about.map((a) => <button key={a.id} type="button" onClick={() => open(a.kind, a.id)} className="rounded-chip bg-hover px-2 py-0.5 hover:bg-press">{a.title}</button>)}</div>}
          <FieldList item={r.item} fields={r.fields.filter((f) => f.key !== "owner" && f.key !== "body" && f.key !== "title" && !(kind === "task" && f.key === "status"))} shown={SHOWN[kind]} onEdit={r.edit} />
          {body && <Body key={String(r.item.values.body ?? "")} value={String(r.item.values.body ?? "")} label={body.label} onSave={(v) => r.edit("body", v)} />}
          {full && <><Composer about={{ kind, id }} /><Timeline kind={kind} id={id} /></>}
        </div>}
    </Peek>
  );
}
function Body({ value, label, onSave }: { value: string; label: string; onSave: (v: string) => Promise<void> }) {
  const [t, setT] = useState(value), { error, act } = useAct();
  return <div className="flex flex-col gap-1">{error && <Notice text={error} />}<TextArea label={label} placeholder="Write something…" value={t} onChange={setT} rows={6} maxLength={20000} onBlur={() => { if (t !== value) void act(() => onSave(t)); }} /></div>;
}

