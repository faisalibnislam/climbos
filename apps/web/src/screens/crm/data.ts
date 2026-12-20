"use client";
// Reading and changing people, companies, deals, tasks and notes. Every screen shares these, so a change in one place shows in the others.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Field, Filter, Kind, Query, Value } from "@climbos/crm";
import { sendable } from "@/ui/value";
import { call, Problem, refresh, useData, type Answer } from "@/lib/call";
import type { Edit } from "@/ui/table";
import { undoable } from "@/ui/toast";
import type { TeamId } from "../app";

export type Item = Answer<"crm.list">["items"][number];
export const THINGS: Record<Kind, { one: string; many: string; path: string; title: string }> = {
  person: { one: "person", many: "people", path: "/app/people", title: "People" }, company: { one: "company", many: "companies", path: "/app/companies", title: "Companies" }, deal: { one: "deal", many: "deals", path: "/app/deals", title: "Deals" }, task: { one: "task", many: "tasks", path: "/app/tasks", title: "Tasks" }, note: { one: "note", many: "notes", path: "/app/notes", title: "Notes" },
};
const listeners = new Set<() => void>();
/** Something changed, here or on another screen: every list and record on screen asks again. */
export function crmChanged() { listeners.forEach((l) => l()); refresh("crm.get", "crm.totals", "happenings.list"); }
export const useChanged = (then: () => void) => { const now = useRef(then); useEffect(() => { now.current = then; }); useEffect(() => { const l = () => now.current(); listeners.add(l); return () => { listeners.delete(l); }; }, []); };

const noFields: Field[] = [];
export const useFields = (team: TeamId, kind: Kind) => { const { data, error } = useData("crm.fields", { team, kind }); const fields = useMemo(() => data?.map((f) => (f.key === "owner" ? { ...f, label: "Assigned to" } : f)) ?? noFields, [data]); return { fields, loaded: data !== undefined, error }; };

/** A list that grows as it is scrolled. What was loaded stays while it asks again. */
export function usePages(team: TeamId, kind: Kind, query: Query | null, size = 100) {
  const key = query === null ? null : JSON.stringify([team, kind, query]), [state, setState] = useState<{ key: string; items: Item[]; next: string | null; total: number; at: number } | null>(null), [error, setError] = useState<Problem | null>(null), turn = useRef(0), busy = useRef(false), now = useRef(state);
  useEffect(() => { now.current = state; });
  const load = useCallback(async (again: boolean) => {
    if (key === null) return; const n = ++turn.current, q = (JSON.parse(key) as [string, Kind, Query])[2], want = again && now.current?.key === key ? now.current.items.length : 0; busy.current = true;
    try {
      let items: Item[] = [], cursor: string | undefined, total = 0, next: string | null = null;
      do { const p = await call("crm.list", { team, kind, query: { ...q, cursor, limit: size } }); if (n !== turn.current) return; items = [...items, ...p.items]; next = p.next; total = p.total; cursor = next ?? undefined; } while (next && items.length < want);
      setState({ key, items: [...new Map(items.map((i) => [i.id, i])).values()], next, total, at: Date.now() }); setError(null);
    } catch (e) { if (n === turn.current) setError(e instanceof Problem ? e : new Problem("server", "That list didn’t load. Try again.")); } finally { if (n === turn.current) busy.current = false; }
  }, [key, team, kind, size]);
  useEffect(() => { const t = setTimeout(() => void load(false), 0), timer = setInterval(() => { if (!document.hidden && !busy.current) void load(true); }, 60_000); return () => { clearTimeout(t); clearInterval(timer); turn.current++; }; }, [load]);
  useChanged(() => void load(true));
  const more = async () => {
    const s = now.current; if (!s?.next || s.key !== key || busy.current) return; busy.current = true; const n = turn.current;
    try { const p = await call("crm.list", { team, kind, query: { ...(JSON.parse(key!) as [string, Kind, Query])[2], cursor: s.next, limit: size } }); if (n === turn.current) setState({ ...s, items: [...new Map([...s.items, ...p.items].map((i) => [i.id, i])).values()], next: p.next, total: p.total }); } catch (e) { if (n === turn.current && e instanceof Problem) setError(e); } finally { if (n === turn.current) busy.current = false; }
  };
  // A new search keeps the old rows until it answers, so typing doesn't blink.
  return { items: state?.items, total: state?.total, more: Boolean(state?.next), onMore: () => void more(), error, at: state?.at, fresh: state?.key === key, again: () => void load(true) };
}

/** Saves changed cells, all the changes of one record together. */
export async function saveEdits(team: TeamId, kind: Kind, edits: Edit[]) {
  const by = new Map<string, Record<string, Value>>(); for (const e of edits) by.set(e.id, { ...by.get(e.id), [e.key]: sendable(e.value) });
  const r = await call("crm.change", { team, kind, list: [...by].map(([id, values]) => ({ id, values })) });
  if (r.failed.length) throw new Problem("invalid", r.failed[0]!.why);
  crmChanged(); return r;
}
/** One change with an undo. */
export async function changeOne(team: TeamId, kind: Kind, item: { id: string; title: string }, field: Pick<Field, "key" | "label">, value: Value) {
  const r = await saveEdits(team, kind, [{ id: item.id, key: field.key, value }]);
  if (r.undo.length) undoable({ text: `Changed ${field.label.toLowerCase()} for ${item.title}.`, undo: async () => { await call("crm.undo", { team, kind, undo: r.undo }); crmChanged(); } });
}
export async function binAll(team: TeamId, kind: Kind, items: { id: string; title: string }[]) {
  const ids = items.map((i) => i.id); for (let n = 0; n < ids.length; n += 500) await call("crm.remove", { team, kind, ids: ids.slice(n, n + 500) }); crmChanged();
  undoable({ text: `Moved ${items.length === 1 ? items[0]!.title : `${items.length.toLocaleString()} ${THINGS[kind].many}`} to the bin.`, undo: async () => { for (let n = 0; n < ids.length; n += 500) await call("crm.restore", { team, kind, ids: ids.slice(n, n + 500) }); crmChanged(); } });
}
/** Every id that matches, for acting on all of them. */
export async function allIds(team: TeamId, kind: Kind, query: Query, most = 10_000) {
  const found: { id: string; title: string }[] = []; let cursor: string | undefined;
  do { const p = await call("crm.list", { team, kind, query: { ...query, cursor, limit: 200 } }); found.push(...p.items.map((i) => ({ id: i.id, title: i.title }))); cursor = p.next ?? undefined; } while (cursor && found.length < most);
  return found;
}
/** Saves a list as a CSV file on this computer. */
export async function exportAll(team: TeamId, kind: Kind, columns: string[], q: { filter?: Filter; sort?: { field: string; down: boolean }; search?: string; ids?: string[] }, onPiece?: (done: number, total: number) => void) {
  let csv = "", cursor: string | undefined, done = 0;
  do { const p = await call("crm.exportPiece", { team, kind, columns, ...q, cursor }); csv += p.csv; done += p.count; onPiece?.(done, p.total); cursor = p.next ?? undefined; } while (cursor);
  const a = document.createElement("a"), url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" })); a.href = url; a.download = `${THINGS[kind].many}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
export const about = (kind: Kind, id: string): Filter => ({ match: "all", rules: [{ field: kind, op: "any", value: [id] }] });
export function useStages(team: TeamId) { const { fields } = useFields(team, "deal"); return useMemo(() => fields.find((f) => f.key === "stage")?.choices ?? [], [fields]); }
/** Won and lost, whatever they were renamed to. */
export const isWon = (v: string, label = "") => /^(won|customer|closed_won)$/i.test(v) || /^won$/i.test(label), isLost = (v: string, label = "") => /^(lost|closed_lost)$/i.test(v) || /^lost$/i.test(label);
