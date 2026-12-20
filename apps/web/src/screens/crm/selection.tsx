"use client";
// What can be done with the chosen rows of a list.
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { Field, Kind, Query, Value } from "@climbos/crm";
import { call, useAct } from "@/lib/call";
import { Button, IconButton, Menu, Notice, Select, Sheet } from "@/ui/kit";
import { ApprovalSheet } from "@/ui/approval";
import { MemberPick } from "@/ui/lookup";
import { Job } from "@/ui/progress";
import { undoable } from "@/ui/toast";
import { EditValue, sendable, ShowValue } from "@/ui/value";
import { useApp } from "../app";
import { EmailCheckSheet, useEmailChecks } from "../email-check";
import { ToSegment } from "./to-segment";
import { allIds, binAll, crmChanged, exportAll, THINGS, type Item } from "./data";

/** One step of a change of many records, with one undo for all of it. */
export function Selection({ kind, fields, query, selected, rows, total, columns, onDone, extra }: { kind: Kind; fields: Field[]; query: Query; selected: string[] | "all"; rows: Item[]; total: number; columns: string[]; onDone: () => void; extra?: (ids: () => Promise<{ id: string; title: string }[]>, count: number) => React.ReactNode }) {
  const { team } = useApp(), router = useRouter(), count = selected === "all" ? total : selected.length, thing = count === 1 ? THINGS[kind].one : THINGS[kind].many, [sheet, setSheet] = useState<"field" | "assign" | "bin" | "segment" | "check" | null>(null), checks = useEmailChecks(), [key, setKey] = useState(""), [value, setValue] = useState<Value>(null), [editing, setEditing] = useState(false), [job, setJob] = useState<{ text: string; done: number; total: number | null } | null>(null), { error, act } = useAct();
  const open = fields.filter((f) => !f.fixed && f.key !== "owner" && !["emails", "website", "firstName", "lastName", "name", "title"].includes(f.key)), field = open.find((f) => f.key === key) ?? open[0];
  const ids = async () => selected === "all" ? await allIds(team, kind, query) : selected.map((id) => ({ id, title: rows.find((r) => r.id === id)?.title ?? THINGS[kind].one }));
  const change = (k: string, v: Value) => void act(async () => {
    setJob({ text: `Changing ${count.toLocaleString()} ${thing}`, done: 0, total: count }); const all = await ids(), undo: Awaited<ReturnType<typeof call<"crm.change">>>["undo"] = []; let done = 0, failed = 0;
    try { for (let n = 0; n < all.length; n += 200) { const r = await call("crm.change", { team, kind, list: all.slice(n, n + 200).map((i) => ({ id: i.id, values: { [k]: sendable(v) } })) }); undo.push(...r.undo); done += r.items.length; failed += r.failed.length; setJob((j) => j && { ...j, done: n + 200 }); } } finally { setJob(null); crmChanged(); }
    setSheet(null); onDone(); undoable({ text: `Changed ${done.toLocaleString()} ${done === 1 ? THINGS[kind].one : THINGS[kind].many}.${failed ? ` ${failed} couldn’t be changed.` : ""}`, undo: async () => { for (let n = 0; n < undo.length; n += 500) await call("crm.undo", { team, kind, undo: undo.slice(n, n + 500) }); crmChanged(); } });
  });
  const take = (all?: boolean) => void act(async () => { setJob({ text: "Making the file", done: 0, total: count }); try { await exportAll(team, kind, all ? fields.map((f) => f.key) : columns.filter((c) => fields.some((f) => f.key === c)), selected === "all" || selected.length > 500 ? { filter: query.filter, sort: query.sort, search: query.search } : { ids: selected }, (done, total) => setJob({ text: "Making the file", done, total })); } finally { setJob(null); } });
  const addresses = async () => { const of = (i: Item) => (Array.isArray(i.values.emails) ? (i.values.emails as string[]) : []); if (selected !== "all") return rows.filter((r) => selected.includes(r.id)).flatMap((r) => of(r).slice(0, 1)); const found: string[] = []; let cursor: string | undefined; do { const p = await call("crm.list", { team, kind, query: { ...query, cursor, limit: 200 } }); found.push(...p.items.flatMap((i) => of(i).slice(0, 1))); cursor = p.next ?? undefined; } while (cursor && found.length < 10_000); return found; };
  const bin = () => act(async () => { await binAll(team, kind, await ids()); onDone(); });
  return (
    <>
      {extra?.(ids, count)}
      {kind === "person" && <Button size="small" onClick={() => setSheet("segment")}>Add to segment</Button>}
      {kind === "person" && checks && <Button size="small" onClick={() => setSheet("check")}>Check emails</Button>}
      <Button size="small" onClick={() => { setKey(open[0]?.key ?? ""); setValue(null); setSheet("field"); }}>Change a field</Button>
      <Button size="small" onClick={() => { setValue(null); setSheet("assign"); }}>Assign</Button>
      <Button size="small" onClick={() => take()}>Export</Button>
      <Menu trigger={<IconButton name="ellipsis" title="More" kind="ghost" />} items={[(kind === "person" || kind === "company") && count > 1 && count <= 5 && selected !== "all" ? { title: "Merge", icon: "code-branch", onClick: () => router.push(`/app/duplicates?kind=${kind}&ids=${selected.join(",")}`) } : null, { title: "Export every field", icon: "download", onClick: () => take(true) }, { title: "Move to the bin", icon: "trash", danger: true, onClick: () => { if (count > 50) setSheet("bin"); else void bin(); } }]} />
      {job && <Sheet open title="Working" onClose={() => undefined} footer={null}><Job {...job} /></Sheet>}
      {error && !sheet && <Notice text={error} />}
      <Sheet open={sheet === "field" && !job} title={`Change ${count.toLocaleString()} ${thing}`} onClose={() => setSheet(null)} onSubmit={() => field && change(field.key, value)} footer={<><Button onClick={() => setSheet(null)}>Cancel</Button><Button type="submit" kind="primary" disabled={!field || editing}>Change {count.toLocaleString()}</Button></>}>
        {field && <div className="flex flex-col gap-3">{error && <Notice text={error} />}<Select label="Field" value={field.key} options={open.map((f) => f.key)} title={(k) => open.find((f) => f.key === k)?.label ?? k} onChange={(k) => { setKey(k); setValue(null); setEditing(false); }} /><div className="min-h-8">{editing ? <EditValue key={field.key} field={field} value={value} onSave={(v) => { setValue(v); setEditing(false); }} onCancel={() => setEditing(false)} /> : <button type="button" onClick={() => setEditing(true)} className="flex min-h-8 w-full items-center rounded-control border border-line-3 px-3 text-left hover:bg-hover">{value === null || value === "" || (Array.isArray(value) && !value.length) ? <span className="text-fg-3">Empty. Click to set it.</span> : <ShowValue field={field} value={value} all />}</button>}</div><p className="text-fg-2">This replaces what {count === 1 ? "this record has" : "these records have"} in {field.label}.</p></div>}
      </Sheet>
      <Sheet open={sheet === "assign" && !job} title={`Assign ${count.toLocaleString()} ${thing}`} onClose={() => setSheet(null)} onSubmit={() => change("owner", value)} footer={<><Button onClick={() => setSheet(null)}>Cancel</Button><Button type="submit" kind="primary">Assign</Button></>}>{error && <Notice text={error} />}<MemberPick label="Assign to" value={value as string | null} onChange={setValue} className="w-full" /></Sheet>
      {sheet === "segment" && <ToSegment count={count} ids={ids} onClose={() => setSheet(null)} onDone={onDone} />}
      {sheet === "check" && <EmailCheckSheet name={`${count.toLocaleString()} people`} find={addresses} onClose={() => setSheet(null)} />}
      <ApprovalSheet open={sheet === "bin"} onClose={() => setSheet(null)} title={`Move ${count.toLocaleString()} ${thing} to the bin?`} what="They leave lists, segments and campaigns. You can put them back for 30 days." act={{ title: `Move ${count.toLocaleString()} to the bin`, doing: "Moving", danger: true, run: async () => { await binAll(team, kind, await ids()); onDone(); } }} />
    </>
  );
}
