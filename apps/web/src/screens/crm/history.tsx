"use client";
// What happened with a person, a company or a deal, and where to write down more.
import { useEffect, useMemo, useState } from "react";
import type { Kind } from "@climbos/crm";
import { call, Problem, useAct, useData, type Answer } from "@/lib/call";
import { day, plural } from "@/lib/format";
import { iso, moment, nearDay } from "@/lib/dates";
import { Button, cx, Field, Icon, Notice, TextArea, Waiting, type IconName } from "@/ui/kit";
import { partColor, type Part } from "@/ui/chart";
import { DateField } from "@/ui/date";
import { MemberPick } from "@/ui/lookup";
import { Failed, useOnline } from "@/ui/states";
import { useApp, type TeamId } from "../app";
import { crmChanged, useChanged } from "./data";

type Happening = Answer<"happenings.list">["items"][number];
const PARTS = { notes: ["Notes", "note-sticky", "customers"], email: ["Email", "envelope", "marketing"], forms: ["Forms", "rectangle-list", "incoming"], meetings: ["Meetings", "calendar", "incoming"], deals: ["Deals", "handshake", "deals"], website: ["Website", "globe", "website"], other: ["Other", "circle-info", "other"] } as const satisfies Record<string, [string, IconName, Part]>;
export const partOf = (kind: string): keyof typeof PARTS => { const a = kind.split(".")[0]!; return a === "note" || a === "task" ? "notes" : a === "email" || a === "segment" || a === "automation" ? "email" : a === "form" ? "forms" : a === "meeting" ? "meetings" : a === "deal" || a === "invoice" ? "deals" : a === "site" || a === "problem" ? "website" : "other"; };
export const PartIcon = ({ kind }: { kind: string }) => { const [title, icon, part] = PARTS[partOf(kind)], c = partColor(part); return <span className="grid size-6 shrink-0 place-items-center rounded-full" style={{ color: c, background: `color-mix(in srgb, ${c} 14%, var(--surface))` }}><Icon name={icon} size={11} label={title} /></span>; };
const small = (k: string) => k === "person.changed" || k === "company.changed" || k === "deal.changed";
const word = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
/** Details a person can read: short plain values, never ids. */
const details = (d: Record<string, unknown>) => Object.entries(d).filter(([k, v]) => !/^(record|kind|id|ids|.*Id|text|body)$/.test(k) && ["string", "number", "boolean"].includes(typeof v) && String(v).length > 0).map(([k, v]) => [word(k), typeof v === "boolean" ? (v ? "Yes" : "No") : String(v)] as const);

function Line({ h }: { h: Happening }) {
  const [open, setOpen] = useState(false), words = typeof h.data.text === "string" ? h.data.text : typeof h.data.body === "string" ? h.data.body : "", text = h.title.includes(words.trim()) ? "" : words, more = details(h.data), [all, setAll] = useState(false);
  return (
    <li className="flex gap-3 py-2">
      <PartIcon kind={h.kind} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2"><span className="min-w-0 flex-1 break-words">{h.title}{h.by && <span className="text-fg-2"> · {h.by}</span>}</span><time dateTime={new Date(h.at).toISOString()} className="shrink-0 text-meta tabular-nums text-fg-2">{new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(h.at)}</time>{more.length > 0 && <button type="button" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} details`} onClick={() => setOpen(!open)} className="grid size-6 shrink-0 place-items-center self-center rounded-tiny text-fg-3 hover:bg-hover hover:text-fg"><Icon name={open ? "chevron-down" : "chevron-right"} size={9} /></button>}</div>
        {text && <p className={cx("mt-0.5 whitespace-pre-wrap break-words text-fg-2", !all && "line-clamp-4")}>{text}</p>}{text.length > 320 && <button type="button" onClick={() => setAll(!all)} className="rounded-tiny text-meta text-sage hover:underline">{all ? "Show less" : "Show all"}</button>}
        {open && <dl className="mt-1.5 grid grid-cols-[minmax(80px,auto)_1fr] gap-x-3 gap-y-1 rounded-control bg-surface-2 p-2.5 text-meta">{more.map(([k, v]) => <div key={k} className="contents"><dt className="text-fg-2">{k}</dt><dd className="break-words">{v}</dd></div>)}</dl>}
      </div>
    </li>
  );
}
export function Timeline({ kind, id }: { kind: "person" | "company" | "deal"; id: string }) {
  const { team } = useApp(), [list, setList] = useState<Happening[]>(), [more, setMore] = useState(false), [error, setError] = useState<string | null>(null), [part, setPart] = useState<keyof typeof PARTS | null>(null), [fields, setFields] = useState(false), [busy, setBusy] = useState(false), { data, error: wrong } = useData("happenings.list", { team, [kind]: id, most: 50 }, 20_000);
  useEffect(() => { if (data) { setList((old) => { const seen = new Set(data.items.map((h) => h.id)), end = data.items.at(-1)?.at ?? 0; return [...data.items, ...(old ?? []).filter((h) => !seen.has(h.id) && h.at <= end)]; }); setMore((m) => (list && list.length > data.items.length ? m : data.more)); } }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const earlier = async () => { setBusy(true); setError(null); try { const p = await call("happenings.list", { team, [kind]: id, before: list!.at(-1)!.at, most: 50 }); setList((l) => [...(l ?? []), ...p.items]); setMore(p.more); } catch (e) { setError(e instanceof Problem ? e.message : "The history didn’t load."); } finally { setBusy(false); } };
  const groups = useMemo(() => { const out: { day: string; items: (Happening | { id: string; changes: Happening[] })[] }[] = []; for (const h of list ?? []) { if (part && partOf(h.kind) !== part) continue; const d = iso(new Date(h.at)); let g = out.at(-1); if (g?.day !== d) out.push(g = { day: d, items: [] }); const last = g.items.at(-1); if (small(h.kind) && !fields) { if (last && "changes" in last) last.changes.push(h); else g.items.push({ id: h.id, changes: [h] }); } else g.items.push(h); } return out; }, [list, part, fields]);
  const here = new Set((list ?? []).map((h) => partOf(h.kind)));
  if (wrong && !list) return <Failed text={wrong.message} />;
  if (!list) return <Waiting text="Loading history" />;
  return (
    <section aria-label="History" className="flex flex-col gap-2">
      {here.size > 1 && <div className="flex flex-wrap gap-1">{([null, ...Object.keys(PARTS).filter((p) => here.has(p as "notes"))] as (keyof typeof PARTS | null)[]).map((p) => <button key={p ?? "all"} type="button" aria-pressed={part === p} onClick={() => setPart(p)} className={cx("h-7 rounded-chip px-2 text-meta", part === p ? "bg-press font-medium" : "text-fg-2 hover:bg-hover")}>{p ? PARTS[p][0] : "All"}</button>)}</div>}
      {!list.length && <p className="py-4 text-fg-2">Nothing has happened yet. Notes, emails, form answers and meetings will show here.</p>}
      {groups.map((g) => <div key={g.day}><h3 className="pt-2 text-meta font-medium text-fg-2">{nearDay(g.day)}</h3><ul className="divide-y divide-line">{g.items.map((h) => "changes" in h ? <li key={h.id} className="flex items-center gap-3 py-2"><PartIcon kind="other" /><button type="button" onClick={() => setFields(true)} className="flex-1 rounded-tiny text-left text-fg-2 hover:text-fg">{h.changes.length === 1 ? h.changes[0]!.title : `${plural(h.changes.length, "change")} to fields`}</button></li> : <Line key={h.id} h={h} />)}</ul></div>)}
      {fields && <button type="button" onClick={() => setFields(false)} className="self-start rounded-tiny text-meta text-sage hover:underline">Fold field changes</button>}
      {error && <Failed text={error} />}{more && <Button className="self-start" disabled={busy} onClick={() => void earlier()}>{busy ? "Loading…" : "Show earlier"}</Button>}
    </section>
  );
}

/** A note or a task on this record. A draft stays until it's saved, even when the panel was closed by mistake. */
export function Composer({ about, start = "note" }: { about: { kind: Kind; id: string }; start?: "note" | "task" }) {
  const { team, me } = useApp(), key = `climbos.draft.${about.id}`, [tab, setTab] = useState(start), [open, setOpen] = useState(false), [text, setText] = useState(""), [title, setTitle] = useState(""), [due, setDue] = useState<string | null>(null), { data: t } = useData("teams.get", { team }), you = t?.people.find((p) => p.you)?.id ?? null, [who, setWho] = useState<string | null | undefined>(undefined), { busy, error, act } = useAct(), online = useOnline();
  useEffect(() => { try { const d = sessionStorage.getItem(key); if (d) { setText(d); setOpen(true); } } catch { /* storage is off */ } }, [key]);
  const type = (v: string) => { setText(v); try { if (v) sessionStorage.setItem(key, v); else sessionStorage.removeItem(key); } catch { /* storage is off */ } };
  const note = () => act(async () => { const t = text.trim(); if (!t) return; await call("crm.create", { team, kind: "note", list: [{ values: { title: t.split("\n")[0]!.slice(0, 80), body: t }, about: [about] }] }); type(""); setOpen(false); crmChanged(); });
  const task = () => act(async () => { const t = title.trim(); if (!t) return; await addTask(team, { title: t, due, owner: who === undefined ? you : who, about: [about] }); setTitle(""); setDue(null); crmChanged(); });
  return (
    <div className="rounded-card border border-line-2 bg-surface p-3" aria-label={`Write something down, as ${me.name}`}>
      <div className="mb-2 flex gap-1">{(["note", "task"] as const).map((x) => <button key={x} type="button" aria-pressed={tab === x} onClick={() => setTab(x)} className={cx("h-7 rounded-chip px-2", tab === x ? "bg-press font-medium" : "text-fg-2 hover:bg-hover")}>{x === "note" ? "Note" : "Task"}</button>)}</div>
      {tab === "note" ? <TextArea label="Note" placeholder="Write a note…" value={text} onChange={type} rows={open ? 4 : 1} onFocus={() => setOpen(true)} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); void note(); } }} maxLength={20000} />
        : <div className="flex flex-col gap-2"><Field label="Task" placeholder="What needs doing?" value={title} onChange={setTitle} maxLength={200} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void task(); } }} /><div className="flex flex-wrap items-center gap-2"><span className="text-fg-2">Due</span><DateField label="Due" value={due} onChange={setDue} quick="future" /><span className="text-fg-2">For</span><MemberPick label="For" value={who === undefined ? you : who} onChange={setWho} className="w-40" /></div></div>}
      {error && <div className="mt-2"><Notice text={error} /></div>}
      {(open || tab === "task") && <div className="mt-2 flex items-center justify-end gap-2">{!online && <span className="text-meta text-amber">You’re offline</span>}<Button kind="primary" disabled={busy || !online || !(tab === "note" ? text.trim() : title.trim())} onClick={() => void (tab === "note" ? note() : task())}>{busy ? "Saving…" : tab === "note" ? "Save note" : "Add task"}</Button></div>}
    </div>
  );
}
/** Due at nine in the morning of that day, in this time zone. */
export async function addTask(team: TeamId, t: { title: string; due: string | null; owner: string | null; about?: { kind: Kind; id: string }[] }) {
  const [made] = await call("crm.create", { team, kind: "task", list: [{ values: { title: t.title, ...(t.due ? { due: moment(t.due, "09:00") } : {}), ...(t.owner ? { owner: t.owner } : {}) }, about: t.about }] }); return made!;
}
