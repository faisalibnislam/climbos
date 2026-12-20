"use client";
// One segment: its rules, the people in it, where it's used and how it grew.
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day } from "@/lib/format";
import { Chart, Line } from "@/ui/chart";
import type { AnyFilter } from "@/ui/filters";
import { Button, Card, Confirm, Empty, IconButton, Menu, Notice, PageHeader, Scroll, Sheet, Tabs, Tag, Waiting } from "@/ui/kit";
import { RecordsPick } from "@/ui/lookup";
import { usePeek } from "@/ui/peek";
import { Failed } from "@/ui/states";
import { DataTable, type TableColumn } from "@/ui/table";
import { toast, undoable } from "@/ui/toast";
import { useApp } from "../app";
import { ConsentTag, Connected } from "../crm/list";
import { RecordPeek } from "../crm/record-view";
import { Rename } from "./campaign";
import { n, people, saveCsv, useTable, WHY } from "./data";
import { StateTag } from "./parts";
import { clean, RuleBuilder, RuleWords, useCount } from "./rules";
import { KIND } from "./segments";

type Segment = Answer<"segments.get">;
const changed = () => refresh("segments.get", "segments.list", "segments.size", "segments.uses");
const TABS = [{ id: "people", title: "People" }, { id: "uses", title: "Used in" }, { id: "size", title: "Size" }];
export const SegmentPage = ({ id }: { id: string }) => <Connected><One id={id} /></Connected>;

function One({ id }: { id: string }) {
  const { team } = useApp(), router = useRouter(), path = usePathname(), q = useSearchParams(), tab = TABS.find((t) => t.id === q.get("tab"))?.id ?? "people", [fast, setFast] = useState(false), { data: s, error } = useData("segments.get", { team, id }, fast ? 2000 : 20_000), { data: used } = useData("segments.uses", { team, id }), uses = used && used.campaigns.length + used.automations.length, [edits, setEdits] = useState(q.get("edit") === "1"), [sheet, setSheet] = useState<"rename" | "add" | "delete" | null>(null), [list, setList] = useState(0), { busy, error: failed, act } = useAct();
  useEffect(() => setFast(Boolean(s?.working || (s && !s.counted))), [s]);
  // Asking it to count again is allowed every few minutes; a refusal needs no words.
  useEffect(() => { void call("segments.refresh", { team, id }).then(changed, () => undefined); }, [team, id]);
  const back = { href: "/app/segments", title: "Segments" };
  if (error) return <><PageHeader title="Segment" back={back} /><div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("segments.get")} /></div></>;
  if (!s) return <><PageHeader title="Segment" back={back} /><Waiting text="Loading this segment" className="p-gutter" /></>;
  const copy = (fixed: boolean) => act(async () => { const r = await call("segments.copy", { team, id, fixed }); refresh("segments.list"); router.push(`/app/segments/${r.id}`); toast({ text: fixed ? "Made a copy that keeps the people who are in it now." : "Made a copy." }); });
  return (
    <>
      <PageHeader title={s.name} back={back} subtitle={<span role="status" className="inline-flex flex-wrap items-center gap-2"><Tag text={KIND[s.kind].text} tone={KIND[s.kind].tone} /><span>{s.counted ? `${people(s.people)}, ${n(s.may)} agreed to email` : "Counting…"}</span></span>} tabs={<Tabs value={tab} tabs={TABS.map((t) => (t.id === "uses" ? { ...t, count: uses } : t))} onChange={(t) => router.replace(t === "people" ? path : `${path}?tab=${t}`, { scroll: false })} />}>
        <Menu trigger={<IconButton name="ellipsis" title="More" />} items={[{ title: "Rename", icon: "pen", onClick: () => setSheet("rename") }, { title: "Duplicate", icon: "clone", onClick: () => void copy(false) }, s.kind === "live" ? { title: "Copy with today’s people", icon: "lock", onClick: () => void copy(true) } : null, { title: "Export as CSV", icon: "download", onClick: () => void act(async () => { toast({ text: "Making the file…" }); const fields = (await call("crm.fields", { team, kind: "person" })).map((f) => f.key); await saveCsv(s.name, (cursor) => call("segments.exportPiece", { team, id, columns: fields, cursor })); }) }, { title: "Delete…", icon: "trash", danger: true, onClick: () => setSheet("delete") }]} />
        {s.kind === "live" ? <Button icon="pen" aria-expanded={edits} onClick={() => setEdits(!edits)}>Change the rules</Button> : <Button icon="user-plus" onClick={() => setSheet("add")}>Add people</Button>}
        <Button kind="primary" icon="paper-plane" disabled={busy} onClick={() => void act(async () => { const r = await call("campaigns.create", { team, segment: id }); refresh("campaigns.list"); router.push(`/app/campaigns/${r.id}`); })}>Email these people</Button>
      </PageHeader>
      <div className="flex flex-col gap-3 px-gutter pt-4 empty:hidden">
        {failed && <Notice text={failed} />}{s.problem && <Notice tone="amber" text={s.problem} />}
        {s.working && <p role="status" className="text-fg-2">Going through your people: {n(s.working.done)} of {n(s.working.total)}</p>}
        {s.kind === "live" && (edits ? <Rules s={s} onDone={() => { setEdits(false); if (q.has("edit")) router.replace(path); }} onSaved={() => setList((x) => x + 1)} /> : <p className="text-fg-2"><RuleWords value={s.filter as AnyFilter} /></p>)}
      </div>
      {tab === "people" ? <Members key={list} s={s} onAdd={() => setSheet("add")} /> : <Scroll>{tab === "uses" ? <Uses id={id} /> : <Size id={id} />}</Scroll>}
      <Rename open={sheet === "rename"} value={s.name} what="segment" onClose={() => setSheet(null)} onSave={async (name) => { await call("segments.rename", { team, id, name }); changed(); }} />
      {sheet === "add" && <AddPeople id={id} onClose={() => setSheet(null)} onDone={() => setList((x) => x + 1)} />}
      <Confirm open={sheet === "delete"} title={`Delete the segment ${s.name}?`} text={uses ? "Something may still use it. If it does, climbOS says so and keeps it. The people always stay." : "The people in it stay in climbOS."} onClose={() => setSheet(null)} actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { await call("segments.remove", { team, id }); refresh("segments.list"); router.push("/app/segments"); toast({ text: "Deleted the segment." }); }) }]} />
    </>
  );
}

function Rules({ s, onDone, onSaved }: { s: Segment; onDone: () => void; onSaved: () => void }) {
  const { team } = useApp(), [filter, setFilter] = useState(s.filter as AnyFilter), [asks, setAsks] = useState(false), { data: uses } = useData("segments.uses", { team, id: s.id }), { busy, error, act } = useAct(), same = JSON.stringify(clean(filter)) === JSON.stringify(clean(s.filter as AnyFilter)), { c, busy: counts } = useCount(same ? null : filter);
  const live = uses ? uses.campaigns.filter((x) => x.inUse).length + uses.automations.length : 0, save = () => act(async () => { await call("segments.save", { team, id: s.id, filter: clean(filter) }); changed(); onSaved(); onDone(); toast({ text: "Saved. The people are being worked out again." }); });
  return (
    <Card title="Who is in it"><div className="flex flex-col gap-4 p-4">{error && <Notice text={error} />}<RuleBuilder value={filter} onChange={setFilter} />
      <div className="flex flex-wrap items-center justify-end gap-2">{!same && <span role="status" className="mr-auto text-fg-2 tabular-nums">{counts || !c ? "Counting…" : `${n(s.people)} now, ${c.exact ? "" : "about "}${n(c.people)} after`}</span>}<Button disabled={busy} onClick={onDone}>Cancel</Button><Button kind="primary" disabled={busy || same} onClick={() => (live ? setAsks(true) : void save())}>{busy ? "Saving…" : "Save the rules"}</Button></div></div>
      <Confirm open={asks} title="Change a segment that’s in use?" text={`${live} ${live === 1 ? "campaign or automation uses" : "campaigns and automations use"} it. They follow the new rules from now on.`} onClose={() => setAsks(false)} actions={[{ title: "Save the rules", onClick: () => void save() }]} />
    </Card>
  );
}

type Row = Answer<"segments.people">["items"][number];
const emailOf = (r: Row) => { const v = (r.values as Record<string, unknown>).emails; return typeof v === "string" ? v : Array.isArray(v) ? String(v[0] ?? "") : ""; };
const COLUMNS: TableColumn<Row>[] = [{ key: "name", title: "Name", type: "text", sort: false, width: 240 }, { key: "email", title: "Email", type: "text", sort: false, width: 240 }, { key: "consent", title: "Consent", type: "custom", sort: false, width: 180, cell: (r) => (r.why === "none" ? <span className="text-fg-2">{WHY.none}</span> : r.why === "dead" ? <Tag tone="red" text="Can’t be reached" /> : <ConsentTag state={r.why === "stopped" ? "stopped" : r.why === "unknown" ? "unknown" : "agreed"} />) }, { key: "owner", title: "Assigned to", type: "text", sort: false, width: 160 }, { key: "since", title: "In it since", type: "time", sort: false }];
function Members({ s, onAdd }: { s: Segment; onAdd: () => void }) {
  const { team } = useApp(), table = useTable(COLUMNS.map((c) => c.key)), [pages, setPages] = useState<{ rows: Row[]; next: string | null }>(), [selected, setSelected] = useState<string[]>([]), { error, busy, act } = useAct(), peek = usePeek(), [tick, setTick] = useState(0);
  useEffect(() => { void act(async () => { const p = await call("segments.people", { team, id: s.id, limit: 100 }); setPages({ rows: p.items, next: p.next }); }); }, [act, team, s.id, s.people, s.counted, tick]);
  const rows = useMemo(() => pages?.rows, [pages]);
  const take = () => act(async () => {
    const ids = selected; for (let i = 0; i < ids.length; i += 500) await call("segments.removePeople", { team, id: s.id, people: ids.slice(i, i + 500) });
    setSelected([]); changed(); setTick((t) => t + 1);
    undoable({ text: `Took ${people(ids.length)} out of ${s.name}.`, undo: async () => { for (let i = 0; i < ids.length; i += 500) await call("segments.addPeople", { team, id: s.id, people: ids.slice(i, i + 500) }); changed(); setTick((t) => t + 1); } });
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col pt-3">
      <DataTable label={`People in ${s.name}`} things={["person", "people"]} columns={COLUMNS} view={table.view} onView={table.onView} onHide={table.onHide} rows={rows} total={s.counted ? s.people : undefined} more={Boolean(pages?.next)} onMore={() => { if (pages?.next && !busy) void act(async () => { const p = await call("segments.people", { team, id: s.id, limit: 100, cursor: pages.next! }); setPages((was) => ({ rows: [...(was?.rows ?? []), ...p.items.filter((x) => !was?.rows.some((y) => y.id === x.id))], next: p.next })); }); }} error={error} nameOf={(r) => r.title} valueOf={(r, k) => (k === "name" ? r.title : k === "email" ? emailOf(r) : k === "owner" ? (r.ownerName ?? "") : k === "since" ? new Date(r.since).toISOString() : null)}
        onOpen={(r) => peek.open("person", r.id)} openId={peek.peek?.id ?? null} selected={selected} onSelect={(x) => setSelected(x === "all" ? (rows ?? []).map((r) => r.id) : x)} actions={() => <Button size="small" disabled={busy} onClick={() => void take()}>Take out of the segment</Button>}
        empty={!s.counted || s.working ? <Empty icon="users" title="Working out who is in it" text="They appear here as they’re found." /> : <Empty icon="users" title="Nobody is in it yet" text={s.kind === "live" ? "No one matches these rules today. They join by themselves when they do." : "Add the people you want in this segment."}>{s.kind === "fixed" && <Button kind="primary" icon="user-plus" onClick={onAdd}>Add people</Button>}</Empty>} />
      {peek.peek && <RecordPeek kind="person" id={peek.peek.id} onClose={peek.close} />}
    </div>
  );
}
function AddPeople({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const { team } = useApp(), [who, setWho] = useState<string[]>([]), { busy, error, act } = useAct();
  return <Sheet open title="Add people" width="max-w-[520px]" onClose={onClose} onSubmit={() => void act(async () => { const r = await call("segments.addPeople", { team, id, people: who }); changed(); onDone(); onClose(); toast({ text: r.added === who.length ? `Added ${people(r.added)}.` : `Added ${people(r.added)}. The others were already in it.` }); })} footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || !who.length}>{busy ? "Adding…" : who.length ? `Add ${people(who.length)}` : "Add"}</Button></>}><div className="flex flex-col gap-2">{error && <Notice text={error} />}<RecordsPick kind="person" label="People" value={who} onChange={(l) => setWho(l.slice(0, 500))} /></div></Sheet>;
}

function Uses({ id }: { id: string }) {
  const { team } = useApp(), { data, error } = useData("segments.uses", { team, id }), { data: autos } = useData("automations.list", data?.automations.length ? { team } : null);
  if (error) return <Failed text={error.message} onAgain={() => refresh("segments.uses")} />;
  if (!data) return <Waiting text="Looking where it’s used" />;
  if (!data.campaigns.length && !data.automations.length) return <Empty icon="paper-plane" title="Nothing uses it yet" text="Campaigns and automations that use this segment are listed here." />;
  const row = "flex min-h-10 flex-wrap items-center justify-between gap-3 px-4 py-2 hover:bg-hover";
  return <div className="flex flex-col gap-4">{data.campaigns.length > 0 && <Card title="Campaigns"><div className="divide-y divide-line">{data.campaigns.map((c) => <a key={c.id} href={`/app/campaigns/${c.id}`} className={row}><span className="font-medium">{c.name}</span><span className="flex items-center gap-3 text-fg-2">{day(c.at)}<StateTag state={c.state} /></span></a>)}</div></Card>}{data.automations.length > 0 && <Card title="Automations"><div className="divide-y divide-line">{data.automations.map((a) => <a key={a} href={`/app/automations/${a}`} className={row}><span className="font-medium">{autos?.find((x) => x.id === a)?.name ?? (autos ? "An automation" : "Loading…")}</span></a>)}</div></Card>}</div>;
}
function Size({ id }: { id: string }) {
  const { team } = useApp(), { data, error } = useData("segments.size", { team, id });
  if (error) return <Failed text={error.message} onAgain={() => refresh("segments.size")} />;
  if (!data) return <Waiting text="Loading its size" />;
  const a = data[0], b = data.at(-1), label = (d: string) => new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(d));
  return <Chart title="Size, day by day" note="The last 90 days" summary={a && b ? `${people(b.people)} now, ${n(a.people)} on ${label(a.day)}` : "Nothing yet"} head={["Day", "In the segment", "Agreed to email"]} rows={data.map((d) => [label(d.day), d.people, d.may])} empty={data.length < 2 && "The line starts once it has been counted on two days."}><Line labels={data.map((d) => label(d.day))} series={[{ id: "people", label: "In the segment", part: "customers", values: data.map((d) => d.people) }, { id: "may", label: "Agreed to email", part: "marketing", values: data.map((d) => d.may) }]} /></Chart>;
}
