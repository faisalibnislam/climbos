"use client";
// The team's own fields on people, companies and deals, and the stages a deal goes through.
import { useState } from "react";
import type { Field as Shape, FieldType } from "@climbos/crm";
import { call, refresh, useAct, useData } from "@/lib/call";
import { COLORS, Dot } from "@/ui/combobox";
import { Button, ButtonLink, Card, Confirm, Empty, Field, IconButton, Menu, Notice, Row, Segmented, Select, Sheet, Tag, Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { toast } from "@/ui/toast";
import { manages, useApp } from "../app";

type K = "person" | "company" | "deal";
const KINDS = [{ id: "person", title: "People" }, { id: "company", title: "Companies" }, { id: "deal", title: "Deals" }] as const;
export const TYPE = { text: "Text", long: "Long text", number: "Number", money: "Money", date: "Date", time: "Date and time", yes: "Yes or no", choice: "One choice", choices: "Several choices", emails: "Email addresses", phones: "Phone numbers", link: "Link", place: "Address", rating: "Rating", record: "Another record", member: "Team member" } satisfies Record<FieldType, string>;
const NEW = ["text", "long", "number", "money", "date", "time", "yes", "choice", "choices", "emails", "phones", "link", "place", "rating"] as const;
type One = { value?: string; label: string; color?: string; key: number };
let count = 0;

export function Fields() {
  const { team, role } = useApp(), can = manages(role), [kind, setKind] = useState<K>("person"), { data: link } = useData("crmLink.status", { team }), { data, error } = useData("crm.fields", link ? { team, kind } : null), [edits, setEdits] = useState<{ field: Shape | null } | null>(null), [asks, setAsks] = useState<Shape | null>(null), { busy, error: failed, act } = useAct();
  if (link === null) return <Empty icon="users" title="Your customer list isn’t connected yet" text="Fields are kept with your customers."><ButtonLink kind="primary" href="/app/settings/connections">Connect it</ButtonLink></Empty>;
  return (
    <>
      {!can && <Notice tone="amber" text="Only the team’s owner and admins can change fields." />}{failed && <Notice text={failed} />}
      <div><Segmented label="Fields of" value={kind} options={KINDS} onChange={setKind} /></div>
      {error ? <Failed text={error.message} onAgain={() => refresh("crm.fields")} /> : !data ? <Waiting text="Loading fields" /> : (
        <Card title="Fields" note={data.some((f) => f.custom) ? undefined : `Add a field for anything else you want to keep about ${KINDS.find((k) => k.id === kind)!.title.toLowerCase()}.`} action={can && <Button size="small" icon="plus" onClick={() => setEdits({ field: null })}>New field</Button>}>
          {data.map((f) => { const stage = kind === "deal" && f.key === "stage"; return <Row key={f.key} title={f.key === "owner" ? "Assigned to" : f.label} note={`${TYPE[f.type]}${f.choices ? ` · ${f.choices.length}` : ""}`}><Tag text={f.fixed ? "Filled in by climbOS" : f.custom ? "Yours" : "Built in"} />{can && stage && <Button size="small" onClick={() => setEdits({ field: f })}>Edit stages</Button>}{can && f.custom && <Menu trigger={<IconButton name="ellipsis" kind="ghost" title={`More for ${f.label}`} />} items={[{ title: f.choices ? "Rename or edit choices" : "Rename", icon: "pen", onClick: () => setEdits({ field: f }) }, { title: "Delete…", icon: "trash", danger: true, onClick: () => setAsks(f) }]} />}</Row>; })}
        </Card>)}
      {edits && <Edit key={edits.field?.key ?? "new"} kind={kind} field={edits.field} onClose={() => setEdits(null)} />}
      <Confirm open={asks !== null} title={`Delete the field ${asks?.label}?`} text={`Everything written in it is erased for all ${KINDS.find((k) => k.id === kind)!.title.toLowerCase()}. This can’t be undone.`} actions={[{ title: "Delete field", danger: true, onClick: () => { const f = asks!; setAsks(null); if (!busy) void act(async () => { await call("crm.removeField", { team, kind, key: f.key }); refresh("crm.fields"); toast({ text: `Deleted the field ${f.label}.` }); }); } }]} onClose={() => setAsks(null)} />
    </>
  );
}
function Edit({ kind, field: f, onClose }: { kind: K; field: Shape | null; onClose: () => void }) {
  const { team } = useApp(), stage = kind === "deal" && f?.key === "stage", [name, setName] = useState(f?.label ?? ""), [type, setType] = useState<(typeof NEW)[number]>("text"), [list, setList] = useState<One[]>(() => (f?.choices ?? [{ label: "", color: "green" }]).map((c) => ({ ...c, key: count++ }))), { busy, error, act } = useAct(), picks = f ? Boolean(f.choices) : type === "choice" || type === "choices", full = list.filter((c) => c.label.trim()), put = (key: number, v: Partial<One>) => setList((l) => l.map((c) => (c.key === key ? { ...c, ...v } : c)));
  const move = (i: number, by: number) => setList((l) => { const n = [...l], [x] = n.splice(i, 1); n.splice(i + by, 0, x!); return n; });
  return (
    <Sheet open title={stage ? "Deal stages" : f ? `Edit ${f.label}` : "New field"} onClose={onClose} onSubmit={() => void act(async () => { const choices = picks ? full.map(({ value, label, color }) => ({ value, label: label.trim(), color })) : undefined; if (f) await call("crm.changeField", { team, kind, key: f.key, label: stage ? undefined : name.trim(), choices }); else await call("crm.addField", { team, kind, label: name.trim(), type, choices }); refresh("crm.fields"); onClose(); toast({ text: f ? "Saved." : `Added the field ${name.trim()}.` }); })} footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || (!stage && !name.trim()) || (picks && !full.length)}>{busy ? "Saving…" : f ? "Save" : "Add field"}</Button></>}>
      <div className="flex flex-col gap-4">{error && <Notice text={error} />}
        {!stage && <label className="flex flex-col gap-1.5"><span className="font-medium">Name</span><Field label="Name" maxLength={60} value={name} onChange={setName} focus /></label>}
        {!f && <div className="flex flex-col gap-1.5"><span className="font-medium">Type</span><Select label="Type" value={type} options={NEW} title={(t) => TYPE[t]} onChange={setType} className="w-full" /><span className="text-meta text-fg-2">A field’s type can’t be changed later.</span></div>}
        {picks && <fieldset className="flex flex-col gap-2"><legend className="mb-1.5 font-medium">{stage ? "Stages, in the order of the board" : "Choices"}</legend>{list.map((c, i) => <div key={c.key} className="flex items-center gap-1.5"><Menu align="start" trigger={<button type="button" aria-label={`Colour of ${c.label || "this choice"}`} className="grid size-8 shrink-0 place-items-center rounded-control border border-line-3"><Dot color={c.color ?? "gray"} /></button>} items={COLORS.map((x) => ({ title: x.replace(/^./, (a) => a.toUpperCase()), on: x === c.color, onClick: () => put(c.key, { color: x }) }))} /><Field label={`Choice ${i + 1}`} maxLength={60} value={c.label} onChange={(label) => put(c.key, { label })} /><IconButton name="arrow-up" kind="ghost" title="Move up" disabled={i === 0} onClick={() => move(i, -1)} /><IconButton name="arrow-down" kind="ghost" title="Move down" disabled={i === list.length - 1} onClick={() => move(i, 1)} /><IconButton name="xmark" kind="ghost" title="Remove" disabled={list.length === 1} onClick={() => setList((l) => l.filter((x) => x.key !== c.key))} /></div>)}<Button size="small" icon="plus" className="self-start" onClick={() => setList((l) => [...l, { key: count++, label: "", color: COLORS[l.length % COLORS.length] }])}>{stage ? "Add a stage" : "Add a choice"}</Button>{f && <p className="text-meta text-fg-2">One that records still use can’t be removed. Move them first.</p>}</fieldset>}</div>
    </Sheet>
  );
}
