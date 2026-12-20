"use client";
// Joining records that are the same person or company.
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Field, Value, Values } from "@climbos/crm";
import { call, refresh, useAct, useData } from "@/lib/call";
import { when } from "@/lib/format";
import { Button, Card, Confirm, cx, Empty, Notice, PageHeader, Scroll, Tabs, Tag, textLink, Waiting } from "@/ui/kit";
import { RecordPick } from "@/ui/lookup";
import { Job } from "@/ui/progress";
import { Failed } from "@/ui/states";
import { toast, undoable } from "@/ui/toast";
import { sendable, ShowValue } from "@/ui/value";
import { useApp } from "../app";
import { crmChanged, THINGS, useFields, type Item } from "./data";
import { Connected } from "./list";

type Two = "person" | "company";
type Rec = Pick<Item, "id" | "title" | "values" | "createdAt" | "updatedAt">;
type Group = { id: string | null; why: string[]; items: Rec[] };
const none = (v: Value | undefined) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length), same = (a: Value | undefined, b: Value | undefined) => (none(a) && none(b)) || JSON.stringify(sendable(a ?? null)) === JSON.stringify(sendable(b ?? null));
const JOINED = ["emails", "phones"], filled = (i: Rec) => Object.values(i.values).filter((v) => !none(v)).length;

export const DuplicatesPage = () => <Connected><Page /></Connected>;
function Page() {
  const { team } = useApp(), q = useSearchParams(), router = useRouter(), kind: Two = q.get("kind") === "company" ? "company" : "person", ids = q.get("ids")?.split(",").filter(Boolean) ?? [], [chosen, setChosen] = useState<string[]>(ids), { fields } = useFields(team, kind);
  useEffect(() => { setChosen(q.get("ids")?.split(",").filter(Boolean) ?? []); }, [q]);
  return (
    <>
      <PageHeader title="Merge duplicates" subtitle="Records that look like the same person or company" back={{ href: THINGS[kind].path, title: THINGS[kind].title }} tabs={<Tabs value={kind} tabs={[{ id: "person", title: "People", href: "/app/duplicates?kind=person" }, { id: "company", title: "Companies", href: "/app/duplicates?kind=company" }]} />} />
      <Scroll>{chosen.length ? <Chosen kind={kind} ids={chosen} fields={fields} onIds={setChosen} onDone={(id) => router.push(`${THINGS[kind].path}/${id}`)} /> : <Found key={kind} kind={kind} fields={fields} />}</Scroll>
    </>
  );
}

/** The ones somebody picked in a list. */
function Chosen({ kind, ids, fields, onIds, onDone }: { kind: Two; ids: string[]; fields: Field[]; onIds: (ids: string[]) => void; onDone: (id: string) => void }) {
  const { team } = useApp(), [items, setItems] = useState<Item[] | null>(null), [error, setError] = useState<string | null>(null), key = ids.join();
  useEffect(() => { let off = false; setItems(null); Promise.all(key.split(",").map((id) => call("crm.get", { team, kind, id }))).then((l) => { if (!off) setItems(l.map((x) => x.item)); }, (e: unknown) => { if (!off) setError(e instanceof Error ? e.message : "They didn’t load."); }); return () => { off = true; }; }, [key, kind, team]);
  return <div className="flex flex-col gap-section">
    {error ? <Failed text={error} /> : !items ? <Waiting text="Opening the records" /> : items.length < 2 ? <p>{`Choose who ${items[0]!.title} is the same as.`}</p> : <GroupCard kind={kind} fields={fields} group={{ id: null, why: [], items }} onGone={(id) => id && onDone(id)} />}
    {ids.length < 5 && <div className="max-w-sm"><RecordPick label={`Add another ${THINGS[kind].one}`} placeholder={`Add another ${THINGS[kind].one}`} kind={kind} create={false} value={null} onChange={(r) => { if (r && !ids.includes(r.id)) onIds([...ids, r.id]); }} className="w-full" /></div>}
    <p><a href={`/app/duplicates?kind=${kind}`} className={textLink}>See every duplicate climbOS found</a></p>
  </div>;
}

function Found({ kind, fields }: { kind: Two; fields: Field[] }) {
  const { team } = useApp(), { busy, error, act } = useAct(), [quick, setQuick] = useState(false), { data: look, error: noLook } = useData("crmSync.lookOf", { team, kind }, quick ? 1500 : 60_000), going = look?.status === "reading" || look?.status === "comparing", [groups, setGroups] = useState<Group[] | null>(null), [next, setNext] = useState<string | null>(null), asked = useRef(false);
  useEffect(() => { setQuick(going); }, [going]);
  const load = useCallback(async (cursor?: string) => { const p = await call("crmSync.duplicates", { team, kind, cursor }); setGroups((o) => cursor ? [...(o ?? []), ...p.groups] : p.groups); setNext(p.next); }, [team, kind]);
  const start = useCallback(() => act(async () => { await call("crmSync.look", { team, kind }); await refresh("crmSync.lookOf"); }), [act, team, kind]);
  useEffect(() => { if (look === undefined) return; if (look === null) { if (!asked.current) { asked.current = true; void start(); } return; } if (!going) void act(() => load()); }, [look === undefined, look?.id, going]); // eslint-disable-line react-hooks/exhaustive-deps
  const order = groups && [...groups].sort((a, b) => Number(sure(b)) - Number(sure(a)));
  if (noLook) return <Failed text={noLook.message} />;
  return (
    <div className="flex flex-col gap-section">
      {error && <Notice text={error} />}
      {look?.problem && <Notice tone="amber" text={look.problem} />}
      {going ? <Card><div className="p-4"><Job text={`Looking for ${kind === "person" ? "people" : "companies"} who are here twice`.replace("companies who", "companies that")} done={look.done} total={look.status === "comparing" ? null : look.total || null} canLeave onStop={() => void act(async () => { await call("crmSync.stopLook", { team, kind }); await refresh("crmSync.lookOf"); })} /></div></Card>
        : <div className="flex items-center justify-between gap-3"><span className="text-meta text-fg-2">{look?.finishedAt ? `Last looked ${when(look.finishedAt)}` : ""}</span><Button size="small" icon="arrows-rotate" disabled={busy} onClick={() => void start()}>Look again</Button></div>}
      {!going && (order === null ? (error ? null : <Waiting text="Loading duplicates" />) : order.length ? order.map((g) => <GroupCard key={g.id} kind={kind} fields={fields} group={g} onGone={() => setGroups((o) => o?.filter((x) => x.id !== g.id) ?? null)} onBack={() => void load()} />) : <Empty icon="circle-check" title="No duplicates" text={kind === "person" ? "climbOS looks for the same email, phone, or name at one company." : "climbOS looks for the same website or name."} />)}
      {next && !going && <Button className="self-center" disabled={busy} onClick={() => void act(() => load(next))}>Show more</Button>}
    </div>
  );
}
const sure = (g: Group) => g.why.some((w) => /email|phone|website|linkedin/i.test(w));

function GroupCard({ kind, fields, group, onGone, onBack }: { kind: Two; fields: Field[]; group: Group; onGone: (kept?: string) => void; onBack?: () => void }) {
  const { team } = useApp(), { busy, error, act } = useAct(), { items } = group, best = [...items].sort((a, b) => filled(b) - filled(a) || a.createdAt - b.createdAt)[0]!, [keepId, setKeep] = useState(best.id), keep = items.find((i) => i.id === keepId) ?? items[0]!, [pick, setPick] = useState<Record<string, string>>({}), [all, setAll] = useState(false), [asks, setAsks] = useState(false);
  const rows = fields.filter((f) => !f.fixed && items.some((i) => !none(i.values[f.key]))), differ = rows.filter((f) => items.some((i) => !same(i.values[f.key], items[0]!.values[f.key]))), shown = all ? rows : differ;
  // The kept record's own value first, then the newest one that has any.
  const from = (f: Field) => pick[f.key] ?? (!none(keep.values[f.key]) ? keep.id : [...items].sort((a, b) => b.updatedAt - a.updatedAt).find((i) => !none(i.values[f.key]))?.id ?? keep.id);
  const merge = () => act(async () => {
    const values: Values = {}; for (const f of differ) if (!JOINED.includes(f.key)) { const v = items.find((i) => i.id === from(f))?.values[f.key]; if (!same(v, keep.values[f.key])) values[f.key] = sendable(v ?? null); }
    const made = await call("crm.merge", { team, kind, keep: keep.id, others: items.filter((i) => i.id !== keep.id).map((i) => i.id), ...(Object.keys(values).length ? { values } : {}) });
    crmChanged(); toast({ text: `Merged into ${made.title}.` }); onGone(keep.id);
  });
  const cols = { gridTemplateColumns: `8rem repeat(${items.length}, minmax(10rem, 1fr))` }, radio = (on: boolean) => <span aria-hidden className={cx("grid size-4 shrink-0 place-items-center rounded-full border", on ? "border-sage bg-sage" : "border-line-3 bg-surface")}>{on && <span className="size-1.5 rounded-full bg-white" />}</span>;
  return (
    <Card title={`${best.title} · ${items.length} records`} action={<div className="flex flex-wrap gap-1">{group.why.map((w) => <Tag key={w} tone={/email|phone|website|linkedin/i.test(w) ? "green" : "amber"} text={w} />)}</div>}>
      <div className="overflow-x-auto"><div className="min-w-fit px-4 py-2">
        <div role="radiogroup" aria-label="Which record to keep" className="grid items-start gap-x-3 py-1.5" style={cols}><span />{items.map((i) => <button key={i.id} type="button" role="radio" aria-checked={i.id === keep.id} onClick={() => { setKeep(i.id); setPick({}); }} className="flex items-start gap-2 rounded-chip text-left">{radio(i.id === keep.id)}<span className="min-w-0"><span className="block font-medium">Keep this one</span><span className="block truncate text-meta text-fg-2">Added {when(i.createdAt)}</span></span></button>)}</div>
        {shown.map((f) => <div key={f.key} role={JOINED.includes(f.key) ? undefined : "radiogroup"} aria-label={f.label} className="grid items-start gap-x-3 border-t border-line py-2" style={cols}>
          <span className="text-fg-2">{f.label}</span>
          {items.map((i) => { const v = i.values[f.key], what = none(v) ? <span className="text-fg-3">Empty</span> : <ShowValue field={f} value={v} all />; return JOINED.includes(f.key) || !differ.includes(f) ? <span key={i.id} className="min-w-0 break-words">{what}</span> : <div key={i.id} className="flex min-w-0 items-start gap-2"><button type="button" role="radio" aria-checked={from(f) === i.id} aria-label={`${f.label} from ${i.title}`} onClick={() => setPick((o) => ({ ...o, [f.key]: i.id }))} className="mt-0.5 rounded-full">{radio(from(f) === i.id)}</button><span className="min-w-0 break-words">{what}</span></div>; })}
          {JOINED.includes(f.key) && <span className="col-start-2 text-meta text-fg-3" style={{ gridColumnEnd: -1 }}>All of them are kept.</span>}
        </div>)}
        {rows.length > differ.length && <button type="button" onClick={() => setAll(!all)} className={cx(textLink, "my-2 text-meta")}>{all ? "Hide the fields that agree" : "Show the fields that agree"}</button>}
      </div></div>
      {error && <div className="px-4 pb-3"><Notice text={error} /></div>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-line-2 px-4 py-3">
        {group.id && <Button disabled={busy} onClick={() => void act(async () => { const g = group.id as never; await call("crmSync.notSame", { team, group: g, apart: true }); onGone(); undoable({ text: "They won’t be shown together again.", undo: async () => { await call("crmSync.notSame", { team, group: g, apart: false }); onBack?.(); } }); })}>Not the same</Button>}
        <Button kind="primary" disabled={busy} onClick={() => setAsks(true)}>{busy ? "Merging…" : `Merge into ${keep.title}`}</Button>
      </div>
      <Confirm open={asks} onClose={() => setAsks(false)} title={`Merge these ${items.length} ${THINGS[kind].many}?`} text={`Their history, deals and tasks are joined under ${keep.title}. This can’t be undone.`} actions={[{ title: "Merge", onClick: () => { setAsks(false); void merge(); } }]} />
    </Card>
  );
}
