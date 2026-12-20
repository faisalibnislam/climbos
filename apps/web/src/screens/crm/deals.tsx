"use client";
// Work you're trying to win, as a board or as a table.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Filter, Kind, Money, Query, Ref } from "@climbos/crm";
import { call, useAct, useData } from "@/lib/call";
import { coins } from "@/lib/values";
import { Avatar, Button, cx, Empty, IconButton, Menu, Notice, PageHeader, Segmented, useNarrow, Waiting } from "@/ui/kit";
import { Board, type BoardColumn } from "@/ui/board";
import { useLookup } from "@/ui/lookup";
import { usePeek } from "@/ui/peek";
import { Failed, Stale } from "@/ui/states";
import { DataTable, type TableColumn } from "@/ui/table";
import { ViewBar } from "@/ui/views";
import { manages, useApp } from "../app";
import { exportAll, saveEdits, useChanged, useFields, usePages, type Item } from "./data";
import { Connected } from "./list";
import { NewRecord } from "./new";
import { RecordPeek, useMove } from "./record-view";
import { Selection } from "./selection";
import { useView } from "./use-view";

const START = ["title", "company", "amount", "stage", "closeDate", "owner", "updatedAt"];
export const Deals = () => <Connected><Inside /></Connected>;
function Inside() {
  const { team, role } = useApp(), router = useRouter(), { fields, error: wrong } = useFields(team, "deal"), v = useView("deal", { all: "All deals", mine: "My deals" }, START), [layout, setLayout] = useState<"board" | "table">("board"), [adds, setAdds] = useState<{ stage?: string } | null>(null), [filterOpen, setFilterOpen] = useState(false), narrow = useNarrow(), { peek, open, close } = usePeek(), { error, act } = useAct();
  useEffect(() => { const l = new URLSearchParams(location.search).get("layout") ?? (() => { try { return localStorage.getItem("climbos.deals"); } catch { return null; } })(); if (l === "table" || l === "board") setLayout(l); }, []);
  const lay = (l: "board" | "table") => { setLayout(l); try { localStorage.setItem("climbos.deals", l); } catch { /* storage is off */ } const p = new URLSearchParams(location.search); p.set("layout", l); history.replaceState(null, "", `${location.pathname}?${p}`); };
  const choose = [{ key: "title", label: "Name" }, ...fields] as typeof fields, add = <Button kind="primary" icon="plus" onClick={() => setAdds({})}>New deal</Button>;
  const empty = v.filtered || v.bar.at !== "all" ? <Empty icon="handshake" title="Nothing matches these filters" ><Button onClick={v.filtered ? v.clear : () => v.bar.onPick("all")}>{v.filtered ? "Clear filters" : "All deals"}</Button></Empty> : <Empty icon="handshake" title="No deals yet" text="A deal is a piece of work you hope to win. Add one here, or from a person or company.">{add}</Empty>;
  const common = { fields, query: v.query, empty, openId: peek?.kind === "deal" ? peek.id : null, onOpen: (i: Item) => open("deal", i.id) };
  return (
    <>
      <PageHeader title="Deals" subtitle="Work you’re trying to win" tabs={<ViewBar {...v.bar} {...(layout === "board" ? { columns: undefined, onColumns: undefined } : {})} fields={choose} always="title" names="Deals" findWord="Find deals" filterOpen={filterOpen} onFilterOpen={setFilterOpen} />}>
        {!narrow && <Segmented label="Layout" value={layout} options={[{ id: "board", title: "Board" }, { id: "table", title: "Table" }]} onChange={lay} />}
        <Menu trigger={<IconButton name="ellipsis" title="More" />} items={[narrow ? { title: layout === "board" ? "Show as a table" : "Show as a board", onClick: () => lay(layout === "board" ? "table" : "board") } : null, manages(role) ? { title: "Edit stages", icon: "pen", onClick: () => router.push("/app/settings/fields?kind=deal") } : null, { title: "Bin", icon: "trash", onClick: () => router.push("/app/bin?kind=deal") }, { title: "Export all deals", icon: "download", onClick: () => void act(() => exportAll(team, "deal", fields.map((f) => f.key), {})) }]} />{add}
      </PageHeader>
      {error && <div className="px-gutter pt-3"><Notice text={error} /></div>}
      {wrong && !fields.length ? <div className="p-gutter"><Failed text={wrong.message} /></div> : !fields.length || !v.query ? <Waiting text="Loading deals" /> : layout === "board" ? <Stages {...common} query={v.query} onAdd={(stage) => setAdds({ stage })} /> : <Table {...common} query={v.query} view={v} />}
      <NewRecord kind={adds ? "deal" : null} start={adds ?? undefined} onClose={() => setAdds(null)} />
      {peek && <RecordPeek kind={peek.kind as Kind} id={peek.id} onClose={close} />}
    </>
  );
}
type Common = { fields: ReturnType<typeof useFields>["fields"]; query: Query; empty: React.ReactNode; openId: string | null; onOpen: (i: Item) => void };
function Table({ fields, query, empty, openId, onOpen, view: v }: Common & { view: ReturnType<typeof useView> }) {
  const { team } = useApp(), p = usePages(team, "deal", query), [selected, setSelected] = useState<string[] | "all">([]), columns = useMemo<TableColumn<Item>[]>(() => [{ key: "title", title: "Name", type: "custom", sort: "name", width: 240, cell: (r) => <button type="button" tabIndex={-1} onClick={(e) => { e.stopPropagation(); onOpen(r); }} className="truncate rounded-tiny font-medium hover:underline underline-offset-2">{r.title}</button> }, ...fields.map((f): TableColumn<Item> => ({ key: f.key, title: f.label, type: f.type, field: f, sum: f.key === "amount" ? "sum" : null }))], [fields]); // eslint-disable-line react-hooks/exhaustive-deps
  if (p.error && !p.items) return <div className="p-gutter"><Failed text={p.error.message} onAgain={p.again} /></div>;
  return <>{p.error && <Stale at={p.at ?? Date.now()} onNow={p.again} />}<DataTable label="Deals" things={["deal", "deals"]} nameOf={(r) => r.title} columns={columns} view={v.view} onView={v.change} rows={p.items} total={p.total} more={p.more} onMore={p.onMore} valueOf={(r, k) => r.values[k]} onEdit={async (e) => { await saveEdits(team, "deal", e); }} onOpen={onOpen} openId={openId} selected={selected} onSelect={setSelected} actions={() => <Selection kind="deal" fields={fields} query={query} selected={selected} rows={p.items ?? []} total={p.total ?? 0} columns={["name", ...v.view.columns]} onDone={() => setSelected([])} />} empty={empty} /></>;
}
type Card = Item;
function Stages({ fields, query, empty, openId, onOpen, onAdd }: Common & { onAdd: (stage: string) => void }) {
  const { team } = useApp(), stages = useMemo(() => fields.find((f) => f.key === "stage")?.choices ?? [], [fields]), { data: totals } = useData("crm.totals", { team, kind: "deal", by: "stage", sum: "amount", filter: query.filter as Filter }), [cards, setCards] = useState<Record<string, { items: Card[]; next: string | null } | undefined>>({}), [wrong, setWrong] = useState<string | null>(null), [folds, setFolds] = useState<Record<string, boolean>>({}), mover = useMove(stages), key = JSON.stringify(query);
  const ask = useCallback((stage: string, cursor?: string) => { const q = JSON.parse(key) as Query; return call("crm.list", { team, kind: "deal", query: { filter: { match: "all", rules: [...(q.filter && q.filter.rules.length ? [q.filter] : []), { field: "stage", op: "any", value: [stage] }] }, search: q.search, sort: q.sort, cursor, limit: 50 } }); }, [key, team]);
  const load = useCallback(() => { let off = false; void Promise.all(stages.map(async (s) => [s.value, await ask(s.value)] as const)).then((all) => { if (!off) { setCards(Object.fromEntries(all.map(([k, p]) => [k, { items: p.items, next: p.next }]))); setWrong(null); } }, (e: unknown) => { if (!off) setWrong(e instanceof Error ? e.message : "The deals didn’t load."); }); return () => { off = true; }; }, [ask, stages]);
  useEffect(() => load(), [load]); useChanged(() => void load());
  const currency = Object.values(cards).flatMap((c) => c?.items ?? []).map((i) => (i.values.amount as Money | null)?.currency).find(Boolean) ?? "USD", lastTwo = (n: number) => stages.length > 3 && n >= stages.length - 2;
  const columns: BoardColumn[] = stages.map((s, n) => { const t = totals?.find((x) => x.value === s.value); return { id: s.value, title: s.label, color: s.color ?? "gray", count: query.search ? (cards[s.value]?.items.length ?? 0) : (t?.count ?? cards[s.value]?.items.length ?? 0), sum: t?.sum && !query.search ? coins({ amount: t.sum, currency }) : undefined, folded: folds[s.value] ?? (lastTwo(n) && /won|lost/i.test(s.label)) }; });
  const move = (id: string, to: string) => {
    const from = Object.entries(cards).find(([, c]) => c?.items.some((i) => i.id === id)), deal = from?.[1]?.items.find((i) => i.id === id); if (!from || !deal) return; const was = cards;
    setCards((c) => ({ ...c, [from[0]]: { ...c[from[0]]!, items: c[from[0]]!.items.filter((i) => i.id !== id) }, [to]: { next: c[to]?.next ?? null, items: [{ ...deal, values: { ...deal.values, stage: to } }, ...(c[to]?.items ?? [])] } }));
    mover.move(deal, to).catch((e: unknown) => { setCards(was); setWrong(e instanceof Error ? e.message : "The deal wasn’t moved."); });
  };
  if (!stages.length) return <Failed text="Your customer list has no deal stages." />;
  if (wrong && !Object.keys(cards).length) return <div className="p-gutter"><Failed text={wrong} onAgain={() => void load()} /></div>;
  if (Object.keys(cards).length && Object.values(cards).every((c) => !c?.items.length)) return empty;
  return <>{wrong && <div className="px-gutter pt-3"><Failed text={wrong} onAgain={() => void load()} /></div>}<Board label="Deals by stage" things={["deal", "deals"]} columns={columns} cards={Object.fromEntries(stages.map((s) => [s.value, cards[s.value]?.items]))} more={Object.fromEntries(stages.map((s) => [s.value, Boolean(cards[s.value]?.next)]))} onMore={(s) => void ask(s, cards[s]!.next!).then((p) => setCards((c) => ({ ...c, [s]: { items: [...(c[s]?.items ?? []), ...p.items], next: p.next } })))} card={(i) => <DealCard i={i} />} nameOf={(i) => i.title} onMove={move} onOpen={onOpen} onAdd={onAdd} onFold={(s, f) => setFolds((x) => ({ ...x, [s]: f }))} openId={openId} />{mover.sheet}</>;
}
function DealCard({ i }: { i: Item }) {
  const { members } = useLookup(), company = i.values.company as Ref | null, who = members?.find((m) => m.id === i.values.owner), close = i.values.closeDate ? String(i.values.closeDate) : null, late = close !== null && close < new Date().toISOString().slice(0, 10);
  return (
    <div className="flex flex-col gap-1">
      <div className="break-words font-medium">{i.title}</div>
      <div className="flex gap-2 text-fg-2"><span className="min-w-0 flex-1 truncate">{company?.title}</span>{i.values.amount ? <span className="tabular-nums text-fg">{coins(i.values.amount as Money)}</span> : null}</div>
      <div className="flex items-center gap-2 text-meta text-fg-2">{who && <Avatar name={who.title} size={20} />}<span className={cx("flex-1", late && "text-amber")}>{close ? `Closes ${new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(new Date(`${close}T12:00`))}` : <span className="text-fg-3">No close date</span>}</span></div>
    </div>
  );
}
