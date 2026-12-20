"use client";
// Which saved view a list shows, and how it was changed. Your own views save by themselves; a shared one only for who may change it.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Kind, Query } from "@climbos/crm";
import { call, refresh, useData } from "@/lib/call";
import { ready, type AnyFilter } from "@/ui/filters";
import type { TableView } from "@/ui/table";
import { toast } from "@/ui/toast";
import type { SavedView } from "@/ui/views";
import { useApp } from "../app";

const NONE: AnyFilter = { match: "all", rules: [] };
export function useView(kind: Kind, names: { all: string; mine: string }, start: string[]) {
  const { team, me } = useApp(), { data: t } = useData("teams.get", { team }), { data: saved } = useData("views.list", { team, kind }), you = t?.people.find((p) => p.you)?.id, key = `climbos.view.${team}.${kind}`;
  const [at, setAt] = useState("all"), [mine, setMine] = useState<Record<string, TableView>>({}), [find, setFind] = useState(""), [search, setSearch] = useState(""), timer = useRef<ReturnType<typeof setTimeout> | null>(null), pending = useRef<(() => void) | null>(null);
  useEffect(() => { try { const k = JSON.parse(localStorage.getItem(key) ?? "{}") as { at?: string; mine?: Record<string, TableView> }; setMine(k.mine ?? {}); setAt(new URLSearchParams(location.search).get("view") ?? k.at ?? "all"); } catch { /* storage is off */ } }, [key]);
  const keep = useCallback((a: string, m: Record<string, TableView>) => { try { localStorage.setItem(key, JSON.stringify({ at: a, mine: m })); } catch { /* storage is off */ } }, [key]);
  useEffect(() => { const x = setTimeout(() => setSearch(find.trim()), 250); return () => clearTimeout(x); }, [find]);
  useEffect(() => () => pending.current?.(), []);
  const row = saved?.find((v) => v.id === at), here = row ? at : at === "mine" ? "mine" : "all";
  const base = useMemo<TableView>(() => row ? { filter: row.filter, sort: row.sort, columns: row.columns.length ? row.columns : start, widths: {} } : { filter: here === "mine" && you ? { match: "all", rules: [{ field: "owner", op: "any", value: [you] }] } : { match: "all", rules: [] }, sort: null, columns: start, widths: {} }, [row, here, you, start]);
  const view = mine[here] ? { ...base, ...mine[here] } : base, change = (part: Partial<TableView>) => {
    const next = { ...view, ...part }, m = { ...mine, [here]: next }; setMine(m); keep(here, m);
    if (!row?.canChange) return;
    const send = () => { pending.current = null; call("views.save", { team, id: row.id as never, filter: ready(next.filter), sort: next.sort, columns: next.columns }).then(() => refresh("views.list"), (e: unknown) => toast({ text: e instanceof Error ? e.message : "The view wasn’t saved.", tone: "red" })); };
    if (timer.current) clearTimeout(timer.current); pending.current = send; timer.current = setTimeout(send, 800);
  };
  const pick = (id: string) => { pending.current?.(); if (timer.current) clearTimeout(timer.current); setAt(id); setFind(""); keep(id, mine); const p = new URLSearchParams(location.search); p.set("view", id); history.replaceState(null, "", `${location.pathname}?${p}`); };
  const forget = (id: string) => { const m = { ...mine }; delete m[id]; setMine(m); keep(id, m); };
  const query = useMemo<Query | null>(() => here === "mine" && !you ? null : { filter: ready(view.filter) as Query["filter"], sort: view.sort ?? undefined, search: search || undefined }, [JSON.stringify(view.filter), JSON.stringify(view.sort), search, here, you]); // eslint-disable-line react-hooks/exhaustive-deps
  const views: SavedView[] = [{ id: "all", name: names.all, shared: true, fixed: true }, { id: "mine", name: names.mine, shared: true, fixed: true }, ...(saved ?? []).map((v) => ({ id: v.id as string, name: v.name, shared: v.shared }))];
  const save = async (a: Record<string, unknown>) => { const id = await call("views.save", { team, ...a } as never); await refresh("views.list"); return id as string; };
  const edited = Boolean(mine[here]) && JSON.stringify({ f: ready(view.filter), s: view.sort, c: view.columns }) !== JSON.stringify({ f: ready(base.filter), s: base.sort, c: base.columns });
  return {
    view, change, query, find, setFind, filtered: Boolean(search || ready(view.filter).rules.length), clear: () => { setFind(""); change({ filter: NONE as TableView["filter"] }); }, me,
    bar: {
      views, at: here, onPick: pick, canShare: true, find, onFind: setFind, filter: view.filter as AnyFilter, onFilter: (f: AnyFilter) => change({ filter: f as TableView["filter"] }), columns: view.columns, onColumns: (columns: string[]) => change({ columns }),
      onNew: async (name: string, shared: boolean) => { const id = await save({ kind, name, shared, filter: ready(view.filter), sort: view.sort, columns: view.columns }); forget(here); pick(id); },
      onRename: async (id: string, name: string) => { await save({ id, name }); }, onShare: async (id: string, shared: boolean) => { await save({ id, shared }); },
      onDuplicate: (id: string) => { const v = saved?.find((x) => x.id === id); void save({ kind, name: `${v?.name ?? names.all} copy`, shared: false, filter: ready(view.filter), sort: view.sort, columns: view.columns }).then(pick, (e: unknown) => toast({ text: e instanceof Error ? e.message : "The view wasn’t copied.", tone: "red" })); },
      onDelete: async (id: string) => { await call("views.remove", { team, id: id as never }); await refresh("views.list"); pick("all"); },
      changed: edited && !row?.canChange ? { onBack: () => forget(here) } : null,
    },
  };
}
