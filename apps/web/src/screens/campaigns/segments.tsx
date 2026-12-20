"use client";
// Every segment: groups of people that fill themselves by rules, or that someone filled by hand.
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import type { AnyFilter } from "@/ui/filters";
import { Button, Confirm, cx, Empty, Field, Notice, PageHeader, Radios, Sheet, Tag, Waiting } from "@/ui/kit";
import { RecordsPick } from "@/ui/lookup";
import { Failed } from "@/ui/states";
import { DataTable, type TableColumn } from "@/ui/table";
import { toast } from "@/ui/toast";
import { useApp } from "../app";
import { Connected } from "../crm/list";
import { clean, RuleBuilder } from "./rules";
import { n, people, sorted, useTable } from "./data";
import { Label } from "./parts";

type One = Answer<"segments.list">[number];
export const KIND = { live: { text: "Live", tone: "green", icon: "arrows-rotate" }, fixed: { text: "By hand", tone: "gray", icon: "lock" } } as const;
const COLUMNS: TableColumn<One>[] = [
  { key: "name", title: "Name", type: "text", width: 260 }, { key: "kind", title: "Kind", type: "custom", width: 120, sort: "kind", cell: (s) => <Tag text={KIND[s.kind].text} tone={KIND[s.kind].tone} /> },
  { key: "people", title: "People", type: "custom", sort: "people", width: 120, cell: (s) => <span className="tabular-nums">{s.counted ? n(s.people) : "Counting…"}</span> }, { key: "may", title: "Agreed to email", type: "custom", sort: "may", width: 150, cell: (s) => <span className="tabular-nums">{s.counted ? n(s.may) : ""}</span> },
  { key: "uses", title: "Used in", type: "custom", sort: "uses", width: 110, cell: (s) => <span className="tabular-nums text-fg-2">{s.uses ? n(s.uses) : "Nothing"}</span> }, { key: "changed", title: "Changed", type: "time" },
];
const valueOf = (s: One, k: string) => (k === "name" ? s.name : k === "kind" ? KIND[s.kind].text : k === "people" ? s.people : k === "may" ? s.may : k === "uses" ? s.uses : iso(s.changedAt)), iso = (at: number) => new Date(at).toISOString();

export const Segments = () => <Connected><List /></Connected>;
function List() {
  const { team } = useApp(), router = useRouter(), q = useSearchParams(), { data, error } = useData("segments.list", { team }, 15_000), table = useTable(COLUMNS.map((c) => c.key)), [selected, setSelected] = useState<string[]>([]), [adds, setAdds] = useState(q.get("new") === "1"), [asks, setAsks] = useState<One[] | null>(null), { busy, error: failed, act } = useAct();
  const rows = useMemo(() => sorted(data, table.view.sort, valueOf), [data, table.view.sort]), picked = (rows ?? []).filter((s) => selected.includes(s.id)), add = <Button kind="primary" icon="plus" onClick={() => setAdds(true)}>New segment</Button>;
  return (
    <>
      <PageHeader title="Segments" subtitle="Groups of people you email and automate for">{add}</PageHeader>
      {failed && <div className="px-gutter pt-3"><Notice text={failed} /></div>}
      {error ? <div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("segments.list")} /></div> : !data ? <Waiting text="Loading segments" className="p-gutter" /> :
        <DataTable label="Segments" things={["segment", "segments"]} columns={COLUMNS} view={table.view} onView={table.onView} onHide={table.onHide} rows={rows} total={rows?.length} more={false} onMore={() => undefined} nameOf={(s) => s.name} brief={(s) => [KIND[s.kind].text, s.counted ? `${people(s.people)}, ${n(s.may)} agreed` : "Counting…"].join(" · ")} valueOf={valueOf} onOpen={(s) => router.push(`/app/segments/${s.id}`)} selected={selected} onSelect={(s) => setSelected(s === "all" ? (rows ?? []).map((x) => x.id) : s)}
          actions={() => <>{picked.length === 1 && <Button size="small" disabled={busy} onClick={() => void act(async () => { const r = await call("segments.copy", { team, id: picked[0]!.id }); refresh("segments.list"); router.push(`/app/segments/${r.id}`); })}>Duplicate</Button>}<Button size="small" disabled={busy} onClick={() => setAsks(picked)}>Delete…</Button></>}
          empty={<Empty icon="filter" title="No segments yet" text="A segment is a group of people, such as everyone who filled in a form this month. Campaigns go to a segment.">{add}</Empty>} />}
      {adds && <NewSegment onClose={() => { setAdds(false); if (q.has("new")) router.replace("/app/segments"); }} />}
      <Confirm open={asks !== null} title={asks?.length === 1 ? `Delete the segment ${asks[0]!.name}?` : `Delete ${asks?.length} segments?`} text="The people stay in climbOS. A segment that a campaign or automation still uses can’t be deleted." onClose={() => setAsks(null)} actions={[{ title: "Delete", danger: true, onClick: () => { const l = asks!; void act(async () => { let done = 0; try { for (const s of l) { await call("segments.remove", { team, id: s.id }); done++; } } finally { setSelected([]); refresh("segments.list"); if (done) toast({ text: done === 1 ? "Deleted the segment." : `Deleted ${done} segments.` }); } }); } }]} />
    </>
  );
}

const month = { days: 30 }, all = (...rules: AnyFilter["rules"]): AnyFilter => ({ match: "all", rules });
const STARTS: { title: string; name: string; filter: AnyFilter }[] = [
  { title: "Filled in a form", name: "Filled in a form", filter: all({ did: true, what: "form.filled", within: month }) }, { title: "Clicked an email", name: "Clicked an email", filter: all({ did: true, what: "email.clicked", within: { days: 90 } }) }, { title: "Booked a meeting", name: "Booked a meeting", filter: all({ did: true, what: "meeting.booked", within: month }) },
  { title: "Visited the website", name: "Visited the website", filter: all({ did: true, what: "site.visited", within: month }) }, { title: "Has an open deal", name: "Has an open deal", filter: all({ field: "openDeal", op: "is", value: true }) }, { title: "Agreed to email", name: "Agreed to email", filter: all({ field: "consent", op: "any", value: ["agreed"] }) }, { title: "Everyone", name: "Everyone", filter: all() },
];
function NewSegment({ onClose }: { onClose: () => void }) {
  const { team } = useApp(), router = useRouter(), [name, setName] = useState(""), [kind, setKind] = useState<"live" | "fixed">("live"), [filter, setFilter] = useState<AnyFilter>(all()), [who, setWho] = useState<string[]>([]), { busy, error, act } = useAct(), named = useRef(false);
  return (
    <Sheet open title="New segment" width="max-w-[720px]" onClose={onClose} onSubmit={() => void act(async () => { const r = await call("segments.create", { team, name: name.trim(), kind, ...(kind === "live" ? { filter: clean(filter) } : { people: who }) }); refresh("segments.list"); router.push(`/app/segments/${r.id}`); })} footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || !name.trim()}>{busy ? "Making it…" : "Make segment"}</Button></>}>
      <div className="flex flex-col gap-5">{error && <Notice text={error} />}
        <Label label="Name"><Field label="Name" placeholder="New customers in December" maxLength={100} value={name} onChange={(v) => { named.current = true; setName(v); }} focus /></Label>
        <Radios label="Kind" value={kind} onChange={setKind} options={[{ id: "live", title: "Live", note: "People join and leave by themselves as your rules start or stop being true." }, { id: "fixed", title: "By hand", note: "You choose the people. Nobody joins or leaves by themselves." }]} />
        {kind === "fixed" ? <Label label="People" note={who.length ? `${people(who.length)}. You can add more later.` : "You can also add them later."}><RecordsPick kind="person" label="People" value={who} onChange={(l) => setWho(l.slice(0, 500))} /></Label> : <>
          <Label label="Start from"><div className="flex flex-wrap gap-1.5">{STARTS.map((s) => { const on = JSON.stringify(s.filter) === JSON.stringify(filter); return <button key={s.title} type="button" aria-pressed={on} onClick={() => { setFilter(s.filter); if (!named.current) setName(s.name); }} className={cx("rounded-chip border px-2.5 py-1 max-sm:py-2", on ? "border-sage bg-lime-soft" : "border-line-2 hover:bg-hover")}>{s.title}</button>; })}</div></Label>
          <Label label="Who is in it"><RuleBuilder value={filter} onChange={setFilter} /></Label></>}
      </div>
    </Sheet>
  );
}
