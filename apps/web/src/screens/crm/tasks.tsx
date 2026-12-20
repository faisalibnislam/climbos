"use client";
// What to do next, for you and for the team.
import { useEffect, useMemo, useRef, useState } from "react";
import type { Kind, Query } from "@climbos/crm";
import { call, useAct, useData } from "@/lib/call";
import { iso } from "@/lib/dates";
import { Avatar, Button, cx, Empty, Icon, Notice, PageHeader, Scroll, Tabs, Waiting } from "@/ui/kit";
import { DateField } from "@/ui/date";
import { useLookup } from "@/ui/lookup";
import { usePeek } from "@/ui/peek";
import { Failed, Stale } from "@/ui/states";
import { toast } from "@/ui/toast";
import { useApp } from "../app";
import { crmChanged, saveEdits, usePages, type Item } from "./data";
import { addTask } from "./history";
import { Connected } from "./list";
import { dueOf, RecordPeek } from "./record-view";

export const Tasks = () => <Connected><Inside /></Connected>;
function Inside() {
  const { team } = useApp(), { data: t } = useData("teams.get", { team }), you = t?.people.find((p) => p.you)?.id, { members } = useLookup(), [tab, setTab] = useState<"mine" | "all" | "done">("mine"), [title, setTitle] = useState(""), [due, setDue] = useState<string | null>(null), box = useRef<HTMLInputElement>(null), { busy, error, act } = useAct(), [gone, setGone] = useState<Set<string>>(new Set()), { peek, open, close } = usePeek();
  const rule = (mine: boolean, done: boolean): Query => ({ filter: { match: "all", rules: [{ field: "status", op: done ? "any" : "none", value: ["DONE"] }, ...(mine ? [{ field: "owner", op: "any" as const, value: [you!] }] : []), ...(done ? [{ field: "updatedAt", op: "past" as const, value: 30 }] : [])] }, sort: done ? { field: "updatedAt", down: true } : { field: "due", down: false } });
  const mine = usePages(team, "task", you ? rule(true, false) : null), all = usePages(team, "task", rule(false, false)), done = usePages(team, "task", tab === "done" ? rule(false, true) : null), p = tab === "mine" ? mine : tab === "all" ? all : done;
  useEffect(() => { const key = (e: KeyboardEvent) => { if (e.key === "c" && !e.metaKey && !e.ctrlKey && !e.altKey && !(e.target instanceof HTMLElement && e.target.closest("input,textarea,[contenteditable],[role=dialog]"))) { e.preventDefault(); box.current?.focus(); } }; addEventListener("keydown", key); return () => removeEventListener("keydown", key); }, []);
  const add = () => act(async () => { const text = title.trim(); if (!text) return; await addTask(team, { title: text, due, owner: you ?? null }); setTitle(""); setDue(null); crmChanged(); box.current?.focus(); });
  const tick = (i: Item) => void act(async () => {
    const was = i.values.status, to = was === "DONE" ? "TODO" : "DONE"; setGone((g) => new Set(g).add(i.id));
    try { await saveEdits(team, "task", [{ id: i.id, key: "status", value: to }]); toast({ text: to === "DONE" ? "Done." : "Open again.", undo: () => void call("crm.change", { team, kind: "task", list: [{ id: i.id, values: { status: was ?? "TODO" } }] }).then(crmChanged) }); } finally { setTimeout(() => setGone((g) => { const n = new Set(g); n.delete(i.id); return n; }), 2000); }
  });
  const groups = useMemo(() => { const today = iso(new Date()), week = iso(new Date(Date.now() + 7 * 86_400_000)), g: [string, Item[]][] = tab === "done" ? [["", []]] : [["Overdue", []], ["Today", []], ["This week", []], ["Later", []], ["No date", []]]; for (const i of p.items ?? []) { if (tab === "done") { g[0]![1].push(i); continue; } const d = i.values.due ? iso(new Date(String(i.values.due))) : null; g[!d ? 4 : d < today ? 0 : d === today ? 1 : d <= week ? 2 : 3]![1].push(i); } return g.filter(([, l]) => l.length); }, [p.items, tab]);
  const keys = (e: React.KeyboardEvent) => { const by = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (!by) return; const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-task]")], n = rows.indexOf((e.target as HTMLElement).closest("[data-task]") as HTMLElement); e.preventDefault(); rows[Math.min(rows.length - 1, Math.max(0, n + by))]?.focus(); };
  return (
    <>
      <PageHeader title="Tasks" subtitle="What to do next" tabs={<Tabs tabs={[{ id: "mine", title: "Mine", count: mine.total }, { id: "all", title: "Everyone", count: all.total }, { id: "done", title: "Done" }]} value={tab} onChange={setTab} />}><Button kind="primary" icon="plus" onClick={() => box.current?.focus()}>New task</Button></PageHeader>
      {p.error && p.items && <Stale at={p.at ?? Date.now()} onNow={p.again} />}
      <Scroll><div className="flex flex-col gap-4" onKeyDown={keys}>
        {tab !== "done" && <form onSubmit={(e) => { e.preventDefault(); void add(); }} className="flex items-center gap-2 rounded-card border border-line-2 p-2"><input ref={box} aria-label="Add a task" placeholder="Add a task…" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} className="h-8 min-w-0 flex-1 rounded-tiny bg-transparent px-2 outline-none placeholder:text-fg-3" /><DateField label="Due" value={due} onChange={setDue} quick="future" /><Button type="submit" disabled={busy || !title.trim()}>Add</Button></form>}
        {error && <Notice text={error} />}
        {p.error && !p.items ? <Failed text={p.error.message} onAgain={p.again} /> : !p.items ? <Waiting text="Loading tasks" /> : !p.items.length ? tab === "done" ? <p className="py-6 text-center text-fg-2">Nothing done in the last 30 days.</p> : <Empty icon="square-check" title="Nothing to do" text="Tasks you add here or on a person, company or deal show up in this list."><Button kind="primary" onClick={() => box.current?.focus()}>New task</Button></Empty>
          : groups.map(([name, list]) => <section key={name} aria-label={name || "Done"}>{name && <h2 className="pb-1 text-meta font-medium text-fg-2">{name} · {list.length}</h2>}<ul className="divide-y divide-line border-y border-line">{list.map((i) => { const d = dueOf(i.values.due), is = (i.values.status === "DONE") !== gone.has(i.id), who = members?.find((m) => m.id === i.values.owner); return (
            <li key={i.id} data-task tabIndex={0} aria-label={i.title} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === " ") { e.preventDefault(); tick(i); } if (e.key === "Enter") open("task", i.id); }} className="flex min-h-10 items-center gap-3 px-1 outline-offset-[-2px] hover:bg-hover">
              <button type="button" aria-label={is ? `Open ${i.title} again` : `Mark ${i.title} as done`} onClick={() => tick(i)} className={cx("grid size-7 shrink-0 place-items-center rounded-full", is ? "text-sage" : "text-fg-3 hover:text-sage")}><Icon name={is ? "circle-check" : "circle"} size={16} /></button>
              <button type="button" tabIndex={-1} onClick={() => open("task", i.id)} className="min-w-0 flex-1 py-2 text-left sm:flex sm:items-center sm:gap-3"><span className={cx("block truncate sm:flex-1", is && "text-fg-2 line-through")}>{i.title}</span><span className="block truncate text-fg-2 sm:max-w-56">{i.about.map((a) => a.title).join(", ")}</span></button>
              {d && tab !== "done" && <span className={cx("shrink-0 text-meta", d.late ? "text-amber" : "text-fg-2")}>{d.text}</span>}{who && <Avatar name={who.title} size={20} />}
            </li>); })}</ul></section>)}
        {p.more && <Button className="self-start" onClick={p.onMore}>Show more</Button>}
      </div></Scroll>
      {peek && <RecordPeek kind={peek.kind as Kind} id={peek.id} onClose={close} />}
    </>
  );
}
