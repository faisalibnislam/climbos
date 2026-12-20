"use client";
// People and companies: one table with saved views, and a panel for the one that's open.
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { Kind } from "@climbos/crm";
import { useData, useAct } from "@/lib/call";
import { Avatar, Button, ButtonLink, Empty, IconButton, Menu, Notice, PageHeader, Tag, Waiting } from "@/ui/kit";
import { usePeek } from "@/ui/peek";
import { Failed, Stale } from "@/ui/states";
import { DataTable, type TableColumn } from "@/ui/table";
import { toast } from "@/ui/toast";
import { ViewBar } from "@/ui/views";
import { useApp } from "../app";
import { exportAll, saveEdits, THINGS, useFields, usePages, type Item } from "./data";
import { NewRecord } from "./new";
import { RecordPeek } from "./record-view";
import { Selection } from "./selection";
import { useView } from "./use-view";

const START = { person: ["title", "emails", "company", "jobTitle", "phones", "linkedin", "consent", "owner", "createdAt"], company: ["title", "website", "owner", "address", "linkedin", "createdAt"] };
const WORDS = {
  person: { title: "People", line: "Everyone you know, and what they did", all: "All people", mine: "My people", icon: "users", none: "No people yet", text: "Bring in a sheet of contacts, or add the first person by hand." },
  company: { title: "Companies", line: "The organisations your people work for, including clients", all: "All companies", mine: "My companies", icon: "building", none: "No companies yet", text: "Companies are added when you import people who have one, or by hand." },
} as const;
export const ConsentTag = ({ state, dead }: { state: "agreed" | "unknown" | "stopped"; dead?: string | null }) => dead ? <Tag tone="red" text={dead === "bounced" ? "Bounced" : "Complained"} /> : <Tag tone={state === "agreed" ? "green" : state === "stopped" ? "red" : "gray"} text={state === "agreed" ? "Agreed" : state === "stopped" ? "Stopped" : "Not agreed"} />;
/** Nothing works before the customer list is connected. */
export function Connected({ children }: { children: React.ReactNode }) {
  const { team, role } = useApp(), { data, error } = useData("crmLink.status", { team });
  if (error && data === undefined) return <div className="p-gutter"><Failed text={error.message} /></div>;
  if (data === undefined) return <Waiting text="Opening your customers" />;
  if (!data) return <Empty icon="users" title="Your customer list isn’t connected yet" text={role === "member" ? "An admin connects it once, in Settings." : "Connect it once, and people, companies, deals and tasks work for the whole team."}>{role !== "member" && <ButtonLink kind="primary" href="/app/settings/connections">Connect it</ButtonLink>}</Empty>;
  return children;
}
export const Records = ({ kind }: { kind: "person" | "company" }) => <Connected><List kind={kind} /></Connected>;

function List({ kind }: { kind: "person" | "company" }) {
  const w = WORDS[kind], { team } = useApp(), router = useRouter(), { fields, error: noFields } = useFields(team, kind), v = useView(kind, { all: w.all, mine: w.mine }, START[kind]), pages = usePages(team, kind, v.query), { peek, open, close } = usePeek(), [selected, setSelected] = useState<string[] | "all">([]), [filterOpen, setFilterOpen] = useState(false), [adds, setAdds] = useState(false), { error, act } = useAct();
  const emails = useMemo(() => kind === "person" ? [...new Set((pages.items ?? []).map((i) => (i.values.emails as string[])?.[0]).filter((e): e is string => Boolean(e)))] : [], [pages.items, kind]), tail = emails.slice(-200);
  const { data: consents } = useData("consent.get", tail.length ? { team, emails: tail } : null), [known, setKnown] = useState<Map<string, { state: "agreed" | "unknown" | "stopped"; dead: string | null }>>(new Map());
  useEffect(() => { if (consents) setKnown((m) => { const n = new Map(m); for (const c of consents) n.set(c.email, c); return n; }); }, [consents]);
  useEffect(() => { setSelected([]); }, [v.query]);
  useEffect(() => { const key = (e: KeyboardEvent) => { if (e.key === "c" && !e.metaKey && !e.ctrlKey && !e.altKey && !(e.target instanceof HTMLElement && e.target.closest("input,textarea,[contenteditable],[role=dialog]"))) { e.preventDefault(); setAdds(true); } }; addEventListener("keydown", key); return () => removeEventListener("keydown", key); }, []);
  const names = kind === "person" ? ["firstName", "lastName"] : ["name"], columns = useMemo<TableColumn<Item>[]>(() => [
    { key: "title", title: "Name", type: "custom", sort: names[0], width: 220, cell: (r) => <span className="flex min-w-0 items-center gap-2"><Avatar name={r.title} size={20} square={kind === "company"} /><button type="button" tabIndex={-1} onClick={(e) => { e.stopPropagation(); open(kind, r.id); }} className="truncate rounded-tiny font-medium hover:underline underline-offset-2">{r.title}</button></span> },
    ...(kind === "person" ? [{ key: "consent", title: "Consent", type: "custom" as const, sort: false as const, width: 120, cell: (r: Item) => { const e = (r.values.emails as string[])?.[0], c = e ? known.get(e.toLowerCase()) : undefined; return c ? <ConsentTag {...c} /> : null; } }] : []),
    ...fields.map((f): TableColumn<Item> => ({ key: f.key, title: f.label, type: f.type, field: f })),
  ], [fields, known, kind, open]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = [{ key: "title", label: "Name" }, ...(kind === "person" ? [{ key: "consent", label: "Consent" }] : []), ...fields] as typeof fields, list = pages.items, at = peek?.kind === kind ? (list?.findIndex((i) => i.id === peek.id) ?? -1) : -1;
  const add = <Button kind="primary" icon="plus" onClick={() => setAdds(true)}>New {THINGS[kind].one}</Button>;
  return (
    <>
      <PageHeader title={w.title} subtitle={w.line} tabs={<ViewBar {...v.bar} fields={choose} always="title" names={w.title} findWord={`Find ${THINGS[kind].many}`} filterOpen={filterOpen} onFilterOpen={setFilterOpen} count={pages.total} />}>
        <Menu trigger={<IconButton name="ellipsis" title="More" />} items={[{ title: "Merge duplicates", icon: "code-branch", onClick: () => router.push(`/app/duplicates?kind=${kind}`) }, { title: "Bin", icon: "trash", onClick: () => router.push(`/app/bin?kind=${kind}`) }, { title: `Export all ${THINGS[kind].many}`, icon: "download", onClick: () => void act(async () => { toast({ text: "Making the file. It downloads when it’s ready." }); await exportAll(team, kind, fields.map((f) => f.key), {}); }) }]} />
        <ButtonLink icon="upload" href="/app/import">Import</ButtonLink>{add}
      </PageHeader>
      {error && <div className="px-gutter pt-3"><Notice text={error} /></div>}
      {pages.error && list && <Stale at={pages.at ?? Date.now()} onNow={pages.again} />}
      {(noFields || (pages.error && !list)) ? <div className="p-gutter"><Failed text={(pages.error ?? noFields)!.message} onAgain={pages.again} /></div> : !fields.length ? <Waiting text={`Loading ${THINGS[kind].many}`} /> :
        <DataTable label={w.title} things={[THINGS[kind].one, THINGS[kind].many]} nameOf={(r) => r.title} columns={columns} view={v.view} onView={v.change} rows={list} total={pages.total} more={pages.more} onMore={pages.onMore} valueOf={(r, k) => r.values[k]} onEdit={async (e) => { await saveEdits(team, kind, e); }} onOpen={(r) => open(kind, r.id)} openId={peek?.id ?? null} selected={selected} onSelect={setSelected} onFilter={(k) => { if (fields.some((f) => f.key === k)) { const f = fields.find((x) => x.key === k)!; v.change({ filter: { match: v.view.filter.match, rules: [...v.view.filter.rules, { field: k, op: f.type === "yes" ? "is" : "filled", ...(f.type === "yes" ? { value: true } : {}) }] } }); } setFilterOpen(true); }} onHide={(k) => v.change({ columns: v.view.columns.filter((c) => c !== k) })}
          actions={() => <Selection kind={kind} fields={fields} query={v.query ?? { filter: { match: "all", rules: [] } }} selected={selected} rows={list ?? []} total={pages.total ?? 0} columns={[...names, ...v.view.columns]} onDone={() => setSelected([])} />}
          empty={v.filtered || v.bar.at !== "all" ? <Empty icon={w.icon} title="Nothing matches" text="Change the filters, or look at everyone."><Button onClick={v.filtered ? v.clear : () => v.bar.onPick("all")}>{v.filtered ? "Clear filters" : w.all}</Button></Empty> : <Empty icon={w.icon} title={w.none} text={w.text}>{kind === "person" && <ButtonLink kind="primary" href="/app/import">Import people</ButtonLink>}{add}</Empty>} />}
      <NewRecord kind={adds ? kind : null} onClose={() => setAdds(false)} />
      {peek && <RecordPeek kind={peek.kind as Kind} id={peek.id} onClose={close} onPrev={at > 0 ? () => open(kind, list![at - 1]!.id) : undefined} onNext={at >= 0 && at < (list?.length ?? 0) - 1 ? () => open(kind, list![at + 1]!.id) : undefined} place={at >= 0 ? `${at + 1} of ${(pages.total ?? 0).toLocaleString()}` : undefined} />}
    </>
  );
}
