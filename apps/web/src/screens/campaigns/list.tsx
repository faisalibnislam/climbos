"use client";
// Every campaign, and how each did.
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { Button, ButtonLink, Confirm, Empty, Notice, PageHeader, Tabs, Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { DataTable, type TableColumn } from "@/ui/table";
import { toast } from "@/ui/toast";
import { manages, useApp } from "../app";
import { n, sorted, STATE, useTable, type State } from "./data";
import { campaignsChanged, StateTag } from "./parts";

type One = Answer<"campaigns.list">["items"][number];
const IN: Record<string, State[] | null> = { all: null, drafts: ["draft", "asked"], scheduled: ["scheduled"], sent: ["sending", "paused", "sent", "stopped"] };
const started = (c: One) => c.startedAt !== null, whenOf = (c: One) => c.startedAt ?? c.sendAt ?? c.changedAt;
const COLUMNS: TableColumn<One>[] = [
  { key: "name", title: "Name", type: "text", width: 260, cell: (c) => <span className="truncate">{c.name}</span> }, { key: "state", title: "State", type: "custom", sort: "state", width: 180, cell: (c) => <StateTag state={c.state} /> }, { key: "to", title: "To", type: "custom", sort: "to", width: 200, cell: (c) => <span className="truncate text-fg-2">{c.segment ? c.segment.name : "Nobody yet"}</span> },
  { key: "sent", title: "Sent", type: "number", sum: null }, { key: "clicked", title: "Clicked", type: "number", sum: null }, { key: "stopped", title: "Unsubscribed", type: "number", width: 120, sum: null }, { key: "when", title: "When", type: "time" },
];
const valueOf = (c: One, k: string) => k === "name" ? c.name : k === "state" ? STATE[c.state].text : k === "to" ? (c.segment?.name ?? "") : k === "when" ? new Date(whenOf(c)).toISOString() : !started(c) ? null : k === "sent" ? c.counts.sent : k === "clicked" ? c.counts.clicked : c.counts.stopped;

export function Campaigns() {
  const { team, role } = useApp(), router = useRouter(), [tab, setTab] = useState("all"), { data, error } = useData("campaigns.list", { team }, 20_000), { data: sending } = useData("sending.state", { team }), table = useTable(COLUMNS.map((c) => c.key)), [selected, setSelected] = useState<string[]>([]), [asks, setAsks] = useState<One[] | null>(null), { busy, error: failed, act } = useAct();
  const rows = useMemo(() => sorted(data?.items.filter((c) => !IN[tab] || IN[tab].includes(c.state)), table.view.sort, (c, k) => valueOf(c, k)), [data, tab, table.view.sort]), picked = (rows ?? []).filter((c) => selected.includes(c.id)), drafts = picked.filter((c) => c.state === "draft");
  const add = <Button kind="primary" icon="plus" disabled={busy} onClick={() => void act(async () => { const r = await call("campaigns.create", { team }); refresh("campaigns.list"); router.push(`/app/campaigns/${r.id}`); })}>New campaign</Button>;
  const pick = (t: string) => { setTab(t); setSelected([]); };
  return (
    <>
      <PageHeader title="Campaigns" subtitle="Emails to people who agreed to hear from you" tabs={<Tabs value={tab} onChange={pick} tabs={[{ id: "all", title: "All", count: data?.counts.all }, { id: "drafts", title: "Drafts", count: data?.counts.drafts }, { id: "scheduled", title: "Scheduled", count: data?.counts.scheduled }, { id: "sent", title: "Sent", count: data?.counts.sent }]} />}>{add}</PageHeader>
      {(sending?.problem || failed) && <div className="flex flex-col gap-2 px-gutter pt-3">{sending?.problem && <Notice tone="amber" text={sending.problem}>{sending.ready && manages(role) && <ButtonLink size="small" href="/app/settings/sending">{sending.paused ? "Open Sending" : "Set up sending"}</ButtonLink>}</Notice>}{failed && <Notice text={failed} />}</div>}
      {error ? <div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("campaigns.list")} /></div> : !data ? <Waiting text="Loading campaigns" className="p-gutter" /> :
        <DataTable label="Campaigns" things={["campaign", "campaigns"]} columns={COLUMNS} view={table.view} onView={table.onView} onHide={table.onHide} rows={rows} total={rows?.length} more={false} onMore={() => undefined} nameOf={(c) => c.name} brief={(c) => [STATE[c.state].text, c.segment?.name, started(c) && `${n(c.counts.sent)} sent, ${n(c.counts.clicked)} clicked`].filter(Boolean).join(" · ")} valueOf={valueOf} onOpen={(c) => router.push(`/app/campaigns/${c.id}`)} selected={selected} onSelect={(s) => setSelected(s === "all" ? (rows ?? []).map((c) => c.id) : s)}
          actions={() => <>{picked.length === 1 && <Button size="small" disabled={busy} onClick={() => void act(async () => { const r = await call("campaigns.copy", { team, id: picked[0]!.id }); campaignsChanged(); router.push(`/app/campaigns/${r.id}`); })}>Duplicate</Button>}<Button size="small" disabled={busy || drafts.length !== picked.length} title={drafts.length !== picked.length ? "Only drafts can be deleted." : undefined} onClick={() => setAsks(drafts)}>Delete…</Button></>}
          empty={tab === "all" ? <Empty icon="paper-plane" title="No campaigns yet" text="A campaign is one email to a segment of people who agreed to hear from you.">{add}</Empty> : <Empty icon="paper-plane" title={tab === "drafts" ? "No drafts" : tab === "scheduled" ? "Nothing is scheduled" : "Nothing was sent yet"}><Button onClick={() => pick("all")}>Show all campaigns</Button></Empty>} />}
      <Confirm open={asks !== null} title={asks?.length === 1 ? `Delete the draft ${asks[0]!.name}?` : `Delete ${asks?.length} drafts?`} text={asks?.length === 1 ? "It can’t be brought back." : "They can’t be brought back."} onClose={() => setAsks(null)} actions={[{ title: "Delete", danger: true, onClick: () => { const l = asks!; void act(async () => { let done = 0; try { for (const c of l) { await call("campaigns.remove", { team, id: c.id }); done++; } } finally { setSelected([]); campaignsChanged(); if (done) toast({ text: done === 1 ? "Deleted the draft." : `Deleted ${done} drafts.` }); } }); } }]} />
    </>
  );
}
