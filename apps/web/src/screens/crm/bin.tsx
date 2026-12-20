"use client";
// What was deleted, waiting 30 days to be put back.
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import type { Kind, Query } from "@climbos/crm";
import { call, useAct } from "@/lib/call";
import { when } from "@/lib/format";
import { Box, Button, Confirm, Empty, Notice, PageHeader, Tabs, Tip, Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { toast } from "@/ui/toast";
import { useApp } from "../app";
import { crmChanged, THINGS, usePages } from "./data";
import { Connected } from "./list";

const KINDS: Kind[] = ["person", "company", "deal", "task", "note"], DAYS = 30 * 86_400_000;
const word = (n: number, kind: Kind) => `${n.toLocaleString()} ${n === 1 ? THINGS[kind].one : THINGS[kind].many}`;
export const BinPage = () => <Connected><Page /></Connected>;
function Page() {
  const asked = useSearchParams().get("kind") as Kind | null, kind = asked && KINDS.includes(asked) ? asked : "person";
  return (
    <>
      <PageHeader title="Bin" subtitle="Deleted records wait here for 30 days" back={{ href: THINGS[kind === "note" ? "person" : kind].path, title: THINGS[kind === "note" ? "person" : kind].title }} tabs={<Tabs value={kind} tabs={KINDS.map((k) => ({ id: k, title: THINGS[k].title, href: `/app/bin?kind=${k}` }))} />} />
      <List key={kind} kind={kind} />
    </>
  );
}
function List({ kind }: { kind: Kind }) {
  const { team, role } = useApp(), query = useMemo<Query>(() => ({ deleted: true }), []), p = usePages(team, kind, query), [on, setOn] = useState<Set<string>>(new Set()), [asks, setAsks] = useState(false), { busy, error, act } = useAct(), ids = [...on].filter((id) => p.items?.some((i) => i.id === id));
  const each = async (fn: "crm.restore" | "crm.erase", most: number) => { for (let n = 0; n < ids.length; n += most) await call(fn, { team, kind, ids: ids.slice(n, n + most) }); setOn(new Set()); crmChanged(); };
  if (p.error && !p.items) return <div className="p-gutter"><Failed text={p.error.message} onAgain={p.again} /></div>;
  if (!p.items) return <Waiting text="Loading the bin" />;
  if (!p.items.length) return <Empty icon="trash" title={`No ${THINGS[kind].many} in the bin`} text={`Deleted ${THINGS[kind].many} wait here for 30 days.`} />;
  const erase = <Button kind="destructive" disabled={busy || role === "member"} onClick={() => setAsks(true)}>Erase for good…</Button>;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {error && <div className="px-gutter pt-3"><Notice text={error} /></div>}
      <div className="min-h-0 flex-1 overflow-y-auto"><table className="w-full"><thead className="sticky top-0 z-10 bg-bg text-left text-meta text-fg-2"><tr className="border-b border-line-2"><th className="w-10 py-2 pl-4"><Box label="Select all" on={ids.length === p.items.length} mixed={ids.length > 0} onChange={(v) => setOn(new Set(v ? p.items!.map((i) => i.id) : []))} /></th><th className="font-medium">Name</th><th className="w-44 font-medium max-sm:hidden">Deleted on</th><th className="w-44 pr-4 font-medium">Erased on</th></tr></thead>
        <tbody>{p.items.map((i) => <tr key={i.id} className="h-10 border-b border-line"><td className="pl-4"><Box label={`Select ${i.title}`} on={on.has(i.id)} onChange={(v) => setOn((o) => { const n = new Set(o); if (v) n.add(i.id); else n.delete(i.id); return n; })} /></td><td className="max-w-0 truncate pr-3 font-medium">{i.title}</td><td className="text-fg-2 max-sm:hidden">{i.deletedAt ? when(i.deletedAt) : ""}</td><td className="pr-4 text-fg-2">{i.deletedAt ? new Date(i.deletedAt + DAYS).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : ""}</td></tr>)}</tbody></table>
        {p.more && <div className="flex justify-center p-4"><Button onClick={p.onMore}>Show more</Button></div>}</div>
      {ids.length > 0 && <div className="flex flex-wrap items-center gap-2 border-t border-line-2 px-4 py-2.5"><span className="mr-auto font-medium">{word(ids.length, kind)} selected</span>{role === "member" ? <Tip text="Only an admin can erase for good"><span>{erase}</span></Tip> : erase}<Button kind="primary" disabled={busy} onClick={() => void act(async () => { const n = ids.length; await each("crm.restore", 500); toast({ text: `Put back ${word(n, kind)}.` }); })}>Put back</Button></div>}
      <Confirm open={asks} onClose={() => setAsks(false)} title={`Erase ${word(ids.length, kind)} for good?`} text={ids.length === 1 ? "It can’t be brought back." : "They can’t be brought back."} actions={[{ title: "Erase for good", danger: true, onClick: () => { setAsks(false); void act(async () => { const n = ids.length; await each("crm.erase", 100); toast({ text: `Erased ${word(n, kind)}.` }); }); } }]} />
    </div>
  );
}
