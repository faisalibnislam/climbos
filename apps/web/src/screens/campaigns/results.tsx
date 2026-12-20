"use client";
// What came of a campaign: how far it is, who did what, which links were clicked and what happened after.
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day, when } from "@/lib/format";
import { cash } from "@/lib/values";
import { Bars, Chart, Funnel, Line, Stat } from "@/ui/chart";
import { Button, ButtonLink, Card, Confirm, Empty, IconButton, Menu, Notice, PageHeader, Scroll, Select, Tabs, Waiting } from "@/ui/kit";
import { Job } from "@/ui/progress";
import { Failed } from "@/ui/states";
import { DataTable, type TableColumn } from "@/ui/table";
import { toast } from "@/ui/toast";
import { manages, useApp } from "../app";
import { ToSegment } from "../crm/to-segment";
import { n, people, saveCsv, share, useTable, WHY, type Campaign } from "./data";
import { EmailFrame } from "./frame";
import { campaignsChanged, StateTag } from "./parts";

type What = Parameters<typeof call<"campaigns.people">>[1]["what"];
type Row = Answer<"campaigns.people">["items"][number] & { id: string };
const WHATS: Record<What, string> = { all: "Everyone", waiting: "Still waiting", delivered: "Delivered", clicked: "Clicked", stopped: "Unsubscribed", bounced: "Bounced", complained: "Marked as spam", failed: "Couldn’t be sent", left: "Left out" };
const TABS = [{ id: "results", title: "Results" }, { id: "people", title: "People" }, { id: "links", title: "Links" }, { id: "email", title: "The email" }];

export function Results({ c }: { c: Campaign }) {
  const { team, role } = useApp(), router = useRouter(), path = usePathname(), q = useSearchParams(), tab = TABS.find((t) => t.id === q.get("tab"))?.id ?? "results", going = c.state === "sending" || c.state === "paused", { data, error } = useData("campaigns.results", { team, id: c.id }, going ? 3000 : 30_000), { busy, error: failed, act } = useAct(), [asks, setAsks] = useState<"stop" | "resume" | null>(null), admin = manages(role);
  const r = data ?? null, k = r?.counts ?? c.counts, left = Math.max(0, k.to - k.sent - k.failed), state = r?.state ?? c.state, p = r?.progress, go = (t: string) => router.replace(t === "results" ? path : `${path}?tab=${t}`, { scroll: false });
  useEffect(() => { if (r && r.state !== c.state) refresh("campaigns.get", "campaigns.list"); }, [r, c.state]);
  const stop = <Button size="small" disabled={busy || !admin} title={admin ? undefined : "An admin can stop it for good. You can pause it."} onClick={() => setAsks("stop")}>Stop for good…</Button>;
  return (
    <>
      <PageHeader title={c.name} back={{ href: "/app/campaigns", title: "Campaigns" }} subtitle={<span className="inline-flex flex-wrap items-center gap-2"><StateTag state={state} />{c.startedAt && <span>{when(c.startedAt)}</span>}{c.segment && <span>to {c.segment.name}</span>}</span>} tabs={<Tabs value={tab} onChange={go} tabs={TABS} />}>
        <Menu trigger={<IconButton name="ellipsis" title="More" />} items={[{ title: "Duplicate", icon: "clone", onClick: () => void act(async () => { const x = await call("campaigns.copy", { team, id: c.id }); campaignsChanged(); router.push(`/app/campaigns/${x.id}`); }) }, { title: "Export results as CSV", icon: "download", onClick: () => void act(async () => { toast({ text: "Making the file…" }); await saveCsv(c.name, (cursor) => call("campaigns.exportPiece", { team, id: c.id, cursor })); }) }]} />
      </PageHeader>
      {(failed || error || going || r?.problem || r?.warnings.bounced || r?.warnings.complained || r?.warnings.paused) && <div className="flex flex-col gap-3 px-gutter pt-4">
        {failed && <Notice text={failed} />}{error && <Failed text={error.message} onAgain={() => refresh("campaigns.results")} />}{r?.problem && <Notice tone="amber" text={r.problem} />}
        {r?.warnings.paused ? <Notice text="Sending is paused for your team because too many emails bounced or were marked as spam. Nothing more goes out until an admin looks at it.">{admin && <ButtonLink size="small" href="/app/settings/sending">Open Sending</ButtonLink>}</Notice> : <>{r?.warnings.bounced && <Notice tone="amber" text="More than 5% of these bounced. Clean this segment before you send to it again, or inboxes start to refuse you." />}{r?.warnings.complained && <Notice tone="amber" text="More people than usual marked this as spam. Send only to people who expect to hear from you." />}</>}
        {state === "sending" && <div className="flex flex-wrap items-center gap-3 rounded-card border border-line-2 bg-surface p-4"><div className="min-w-0 flex-1 basis-64">{p && p.phase === "send" || (p?.done ?? 0) > 0 ? <Job text={`Sending to ${people(k.to)}`} done={p!.done} total={p!.total} canLeave slow={r?.waitUntil ? `Today’s limit is reached. The rest goes out from ${when(r.waitUntil)}.` : undefined} /> : <Job text="Getting the list ready" done={0} total={null} canLeave />}</div><Button size="small" icon="pause" disabled={busy} onClick={() => void act(async () => { await call("campaigns.pause", { team, id: c.id }); campaignsChanged(); })}>Pause</Button>{stop}</div>}
        {state === "paused" && <Notice tone="amber" text={`Paused. ${people(left)} ${left === 1 ? "hasn’t" : "haven’t"} got it yet.`}><span className="flex gap-2"><Button size="small" kind="primary" disabled={busy || !admin} title={admin ? undefined : "An admin can go on with it."} onClick={() => setAsks("resume")}>Go on…</Button>{stop}</span></Notice>}
      </div>}
      {tab === "people" ? <People c={c} what={(q.get("what") ?? "") in WHATS ? (q.get("what") as What) : "all"} onWhat={(w) => router.replace(`${path}?tab=people&what=${w}`, { scroll: false })} /> : <Scroll><div className="flex flex-col gap-6">{tab === "links" ? <Links id={c.id} sent={k.sent} /> : tab === "email" ? <TheEmail id={c.id} /> : !r ? !error && <Waiting text="Loading the results" /> : <Numbers r={r} path={path} />}</div></Scroll>}
      <Confirm open={asks === "stop"} title="Stop this campaign for good?" text={`${people(left)} won’t get it. ${people(k.sent)} already did, and that can’t be taken back.`} cancel="Keep sending" onClose={() => setAsks(null)} actions={[{ title: "Stop for good", danger: true, onClick: () => void act(async () => { await call("campaigns.stop", { team, id: c.id }); campaignsChanged(); toast({ text: "Stopped." }); }) }]} />
      <Confirm open={asks === "resume"} title={`Send to the other ${people(left)}?`} text="It goes on right away, where it stopped." onClose={() => setAsks(null)} actions={[{ title: `Send to ${people(left)}`, onClick: () => void act(async () => { await call("campaigns.resume", { team, id: c.id, people: left }); campaignsChanged(); }) }]} />
    </>
  );
}

function Numbers({ r, path }: { r: Answer<"campaigns.results">; path: string }) {
  const { team } = useApp(), k = r.counts, to = (w: What) => `${path}?tab=people&what=${w}`, { data: a, error } = useData("campaigns.after", { team, id: r.id }, 60_000);
  const last = r.startedAt ? Math.min(72, Math.max(1, Math.ceil((Date.now() - r.startedAt) / 3_600_000))) : 72, hours = r.hours.slice(0, last), labels = hours.map((_, i) => (i === 0 ? "First hour" : `Hour ${i + 1}`)), clicks = hours.reduce((x, y) => x + y, 0);
  return (
    <>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3">
        <Stat label="Sent" value={n(k.sent)} note={k.left ? `${n(k.left)} left out` : undefined} href={to("all")} /><Stat label="Delivered" value={n(k.delivered)} note={share(k.delivered, k.sent)} href={to("delivered")} /><Stat label="Clicked" value={n(k.clicked)} note={share(k.clicked, k.delivered)} href={to("clicked")} />
        <Stat label="Unsubscribed" value={n(k.stopped)} note={share(k.stopped, k.delivered)} href={to("stopped")} /><Stat label="Bounced" value={n(k.bounced)} note={share(k.bounced, k.sent)} href={to("bounced")} />{k.complained > 0 && <Stat label="Marked as spam" value={n(k.complained)} note={share(k.complained, k.delivered)} href={to("complained")} />}{k.failed > 0 && <Stat label="Couldn’t be sent" value={n(k.failed)} href={to("failed")} />}
      </div>
      <Chart title="Clicks, hour by hour" note="Since it started going out" summary={`${n(clicks)} people clicked in the first ${last} hours`} head={["Hour", "First clicks"]} rows={hours.map((v, i) => [labels[i]!, v])} empty={last < 3 ? "The line starts once it has been out for three hours." : !clicks && "Nobody has clicked yet."}><Line labels={labels} series={[{ id: "clicks", label: "First clicks", part: "marketing", values: hours }]} /></Chart>
      {error ? <Failed text={error.message} onAgain={() => refresh("campaigns.after")} /> : !a ? <Waiting text="Looking at what happened after" /> : <Chart title="What happened after" note={`Within 30 days of a click${a.exact ? "" : ". At least this many"}${a.worth.length ? `. Deals worth ${a.worth.map((w) => cash(w.amount, w.currency)).join(" and ")}` : ""}`} summary={`${n(a.clicked)} clicked, ${n(a.forms)} filled in a form, ${n(a.meetings)} booked a meeting, ${n(a.deals)} got a deal`} head={["Step", "People"]} rows={[["Delivered", k.delivered], ["Clicked", a.clicked], ["Filled in a form", a.forms], ["Booked a meeting", a.meetings], ["Got a deal", a.deals]]} empty={!a.clicked && "Nobody has clicked yet."}>
        <Funnel steps={[{ id: "d", label: "Delivered", value: k.delivered, part: "marketing" }, { id: "c", label: "Clicked", value: a.clicked, part: "marketing" }, { id: "f", label: "Filled in a form", value: a.forms, part: "incoming" }, { id: "m", label: "Booked a meeting", value: a.meetings, part: "customers" }, { id: "g", label: "Got a deal", value: a.deals, part: "deals" }]} /></Chart>}
      {r.yes && <p className="text-meta text-fg-2">Approved by {r.yes.by ?? "someone who left"} on {day(r.yes.at)}, for {people(r.yes.people)}.</p>}
    </>
  );
}

const STATES: Record<string, string> = { waiting: "Waiting", sent: "Sent", delivered: "Delivered", clicked: "Clicked", stopped: "Unsubscribed", bounced: "Bounced", complained: "Marked as spam", failed: "Couldn’t be sent", left: "Left out" };
const latest = (r: Row) => r.stoppedAt ?? r.clickedAt ?? r.deliveredAt ?? r.sentAt ?? r.at, iso = (at: number | null | undefined) => (at ? new Date(at).toISOString() : null);
const COLUMNS: TableColumn<Row>[] = [{ key: "name", title: "Name", type: "text", sort: false, width: 220 }, { key: "email", title: "Email", type: "text", sort: false, width: 240 }, { key: "state", title: "What happened", type: "custom", sort: false, width: 220, cell: (r) => <span className="truncate">{STATES[r.state] ?? r.state}{r.why && <span className="text-fg-2"> · {WHY[r.why] ?? r.why}</span>}</span> }, { key: "at", title: "When", type: "time", sort: false }, { key: "clicked", title: "Clicked", type: "time", sort: false }];
function People({ c, what, onWhat }: { c: Campaign; what: What; onWhat: (w: What) => void }) {
  const { team } = useApp(), router = useRouter(), table = useTable(COLUMNS.map((x) => x.key)), [rows, setRows] = useState<Row[]>(), [next, setNext] = useState<string | null>(null), [selected, setSelected] = useState<string[]>([]), [adds, setAdds] = useState(false), { error, act, busy } = useAct();
  const load = (cursor?: string) => act(async () => { const p = await call("campaigns.people", { team, id: c.id, what, cursor }); setRows((was) => [...(cursor ? (was ?? []) : []), ...p.items.map((x, i) => ({ ...x, id: x.person ?? `${cursor ?? ""}${i}:${x.email}` }))]); setNext(p.next); });
  useEffect(() => { setRows(undefined); setSelected([]); void load(); }, [team, c.id, what]); // eslint-disable-line react-hooks/exhaustive-deps
  const known = (rows ?? []).filter((r) => selected.includes(r.id) && r.person);
  return (
    <>
      <div className="px-gutter py-3"><Select label="Show" value={what} options={Object.keys(WHATS) as What[]} title={(w) => WHATS[w]} onChange={onWhat} /></div>
      <DataTable label="People" things={["person", "people"]} columns={COLUMNS} view={table.view} onView={table.onView} onHide={table.onHide} rows={rows} total={next ? undefined : rows?.length} more={Boolean(next)} onMore={() => { if (next && !busy) void load(next); }} error={error} nameOf={(r) => r.name || r.email} valueOf={(r, k) => (k === "name" ? r.name || "No name" : k === "email" ? r.email : k === "at" ? iso(latest(r)) : k === "clicked" ? iso(r.clickedAt) : null)} onOpen={(r) => { if (r.person) router.push(`/app/people/${r.person}`); else toast({ text: "They’re not in your customer list any more." }); }}
        selected={selected} onSelect={(s) => setSelected(s === "all" ? (rows ?? []).map((r) => r.id) : s)} actions={() => <Button size="small" disabled={!known.length} onClick={() => setAdds(true)}>Add to segment</Button>} empty={<Empty icon="users" title="Nobody here" text={what === "all" ? "This campaign has not gone to anyone yet." : `Nobody is in “${WHATS[what]}”.`}>{what !== "all" && <Button onClick={() => onWhat("all")}>Show everyone</Button>}</Empty>} />
      {adds && <ToSegment count={known.length} ids={async () => known.map((r) => ({ id: r.person! }))} onClose={() => setAdds(false)} onDone={() => setSelected([])} />}
    </>
  );
}

function Links({ id, sent }: { id: string; sent: number }) {
  const { team } = useApp(), { data, error } = useData("campaigns.links", { team, id }, 30_000);
  if (error) return <Failed text={error.message} onAgain={() => refresh("campaigns.links")} />;
  if (!data) return <Waiting text="Loading the links" />;
  const l = [...data].sort((a, b) => b.people - a.people);
  return <Chart title="Links people clicked" note="Each person counts once for a link" summary={l[0] ? `${l[0].url} was clicked most, by ${people(l[0].people)}` : "No clicks yet"} head={["Link", "People", "Clicks"]} rows={l.map((x) => [x.url, x.people, x.clicks])} empty={!l.length && "Nobody has clicked a link yet."}><Bars bars={l.map((x) => ({ id: x.url, label: x.url.replace(/^https?:\/\/(www\.)?/, ""), value: x.people, text: `${people(x.people)}${sent ? `, ${share(x.people, sent)}` : ""}`, part: "marketing" }))} /></Chart>;
}
function TheEmail({ id }: { id: string }) {
  const { team } = useApp(), { data, error } = useData("campaigns.preview", { team, id });
  return error ? <Failed text={error.message} onAgain={() => refresh("campaigns.preview")} /> : !data ? <Waiting text="Drawing the email" /> : <Card title={data.subject} note={data.preview || undefined}><div className="p-4"><EmailFrame title="The email as it was sent" html={data.html} className="h-[720px] w-full rounded-card border border-line-2" /></div></Card>;
}
