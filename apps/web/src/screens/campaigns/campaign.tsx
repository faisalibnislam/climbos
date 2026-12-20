"use client";
// One campaign: five things to settle before it can go, and its results once it's on its way.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { call, Problem, refresh, useAct, useData } from "@/lib/call";
import { Combobox } from "@/ui/combobox";
import { Button, ButtonLink, Card, Confirm, cx, Field, Icon, IconButton, Menu, Notice, PageHeader, Scroll, Select, Sheet, Tip, Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { toast } from "@/ui/toast";
import { manages, useApp } from "../app";
import { atWords, htmlOf, n, people, useAround, useNow, type Campaign } from "./data";
import { EmailThumb } from "./frame";
import { campaignsChanged, Label, SendTest, StateTag, testCampaign, useMyId, WhenPick } from "./parts";
import { Results } from "./results";
import { FieldWords, LineWords } from "./words";

type Save = Omit<Parameters<typeof call<"campaigns.save">>[1], "team" | "id">;
const clock = (at: number) => new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(at);

export function CampaignPage({ id }: { id: string }) {
  const { team } = useApp(), [fast, setFast] = useState(false), { data, error } = useData("campaigns.get", { team, id }, fast ? 3000 : 15_000), state = data?.state;
  useEffect(() => setFast(state === "scheduled"), [state]);
  const back = { href: "/app/campaigns", title: "Campaigns" };
  if (error) return <><PageHeader title="Campaign" back={back} /><div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("campaigns.get")} /></div></>;
  if (!data) return <><PageHeader title="Campaign" back={back} /><Waiting text="Loading this campaign" className="p-gutter" /></>;
  return ["sending", "paused", "sent", "stopped"].includes(data.state) ? <Results c={data} /> : <Before key={id} c={data} />;
}

/** What was changed here stays on screen until the server says the same. */
function useSaved(c: Campaign) {
  const { team } = useApp(), [mine, setMine] = useState<Save>({}), [rev, setRev] = useState(0), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [at, setAt] = useState<number | null>(null), waiting = useRef<Save>({}), timer = useRef<ReturnType<typeof setTimeout>>(undefined), going = useRef<Promise<void>>(Promise.resolve());
  const flush = useCallback((): Promise<void> => {
    clearTimeout(timer.current); const part = waiting.current; waiting.current = {};
    if (!Object.keys(part).length) return going.current;
    setBusy(true);
    // One after another, so an older save never lands on a newer one.
    going.current = going.current.catch(() => undefined).then(async () => {
      try { const r = await call("campaigns.save", { team, id: c.id, ...part }); setRev(r.rev); setAt(r.at); setError(null); refresh("campaigns.get", "campaigns.list", "campaigns.review"); } catch (e) {
        if (e instanceof Problem && ["offline", "server"].includes(e.code)) { waiting.current = { ...part, ...waiting.current }; clearTimeout(timer.current); timer.current = setTimeout(() => void flush().catch(() => undefined), 5000); setError("Not saved. Trying again…"); } else { setError(e instanceof Problem ? e.message : "That change wasn’t saved. Try again."); if (e instanceof Problem && e.code === "locked") { setMine({}); refresh("campaigns.get"); } }
        throw e;
      } finally { setBusy(false); }
    });
    return going.current;
  }, [team, c.id]);
  const change = (part: Save, soon = false) => { waiting.current = { ...waiting.current, ...part }; setMine((m) => ({ ...m, ...part })); setError(null); clearTimeout(timer.current); timer.current = setTimeout(() => void flush().catch(() => undefined), soon ? 0 : 600); };
  useEffect(() => { if (rev && c.rev >= rev && !busy && !Object.keys(waiting.current).length) { setMine({}); setRev(0); } }, [c.rev, rev, busy]);
  useEffect(() => { const go = () => void flush().catch(() => undefined); addEventListener("pagehide", go); return () => { removeEventListener("pagehide", go); go(); }; }, [flush]);
  return { mine, change, flush, busy, error, said: error ?? (busy || Object.keys(mine).length ? "Saving…" : `Saved at ${clock(at ?? c.changedAt)}`) };
}

type RowId = "to" | "from" | "subject" | "email" | "when";
const ORDER: RowId[] = ["to", "from", "subject", "email", "when"];
function Before({ c }: { c: Campaign }) {
  const { team, role } = useApp(), myId = useMyId(), router = useRouter(), s = useSaved(c), { busy, error, act } = useAct(), admin = manages(role), can = c.state === "draft", m = s.mine;
  const now = { name: m.name ?? c.name, subject: m.subject ?? c.subject, preview: m.preview ?? c.preview, from: m.from === undefined ? c.from : m.from, replyTo: m.replyTo === undefined ? (c.replyTo ?? "") : (m.replyTo ?? ""), when: m.when === undefined ? c.when : m.when, segment: m.segment === undefined ? (c.segment?.gone ? null : (c.segment?.id ?? null)) : m.segment, topic: m.topic === undefined ? (c.topic?.id ?? null) : m.topic };
  const done: Record<RowId, boolean> = { to: m.segment === undefined ? c.settled.to : Boolean(now.segment), from: m.from === undefined ? c.settled.from : Boolean(now.from), subject: m.subject === undefined ? c.settled.subject : Boolean(now.subject.trim()), email: c.settled.email, when: m.when === undefined ? c.settled.when : Boolean(now.when) }, left = ORDER.filter((r) => !done[r]).length;
  const [open, setOpen] = useState<RowId | null>(() => ORDER.find((r) => !done[r]) ?? null), [names, setNames] = useState(false), [asks, setAsks] = useState<"delete" | "cancel" | null>(null), settle = (r: RowId) => setOpen(ORDER.slice(ORDER.indexOf(r) + 1).find((x) => !done[x]) ?? null);
  const { data: segments } = useData("segments.list", can ? { team } : null, 10_000), { data: topics } = useData("consent.topics", { team }), { data: addresses } = useData("sending.addresses", can ? { team } : null), { around } = useAround(team), html = useMemo(() => (c.doc ? htmlOf(c.doc, c.subject, c.preview, around, c.pictures) : null), [c.doc, c.subject, c.preview, c.pictures, around]);
  const a = c.audience, others = a.total - a.people, counting = m.segment !== undefined && m.segment !== (c.segment?.id ?? null), reach = !now.segment ? null : counting || !a.counted ? "Counting…" : `${n(a.people)} of ${n(a.total)} can be emailed`;
  const row = (id: RowId, title: string, text: ReactNode, inside: ReactNode, label = "Change") => {
    const on = can && open === id;
    return (
      <div className="px-4 py-3">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2"><Icon name={done[id] ? "circle-check" : "circle"} size={15} label={done[id] ? "Settled" : "Open"} className={cx("mt-0.5", done[id] ? "text-sage" : "text-fg-3")} /><h2 className="w-16 shrink-0 font-medium">{title}</h2><div className="min-w-0 flex-1 basis-56 break-words text-fg-2">{!on && text}</div>{can && <Button size="small" aria-expanded={on} onClick={() => (on ? settle(id) : setOpen(id))}>{on ? "Done" : done[id] ? "Change" : label}</Button>}</div>
        {on && <div className="mt-3 max-w-[560px] sm:pl-[107px]">{inside}</div>}
      </div>
    );
  };
  const take = () => act(async () => { await call("campaigns.withdraw", { team, id: c.id }); campaignsChanged(); });
  const more = <Menu trigger={<IconButton name="ellipsis" title="More" />} items={[{ title: "Rename", icon: "pen", disabled: !can, onClick: () => setNames(true) }, { title: "Duplicate", icon: "clone", onClick: () => void act(async () => { await s.flush(); const r = await call("campaigns.copy", { team, id: c.id }); refresh("campaigns.list"); router.push(`/app/campaigns/${r.id}`); }) }, { title: "Delete draft…", icon: "trash", danger: true, disabled: !can, onClick: () => setAsks("delete") }]} />;
  const go = <Button kind="primary" disabled={left > 0 || busy} onClick={() => void act(async () => { await s.flush(); router.push(`/app/campaigns/${c.id}/review`); })}>Review and send</Button>;
  return (
    <FieldWords team={team}>
      <PageHeader title={now.name} subtitle={<span role="status" className="inline-flex items-center gap-2"><StateTag state={c.state} /><span className={cx(s.error && "text-amber")}>{can ? s.said : c.changedBy ? `Last changed by ${c.changedBy}` : ""}</span></span>} back={{ href: "/app/campaigns", title: "Campaigns" }}>
        {more}<SendTest off={!c.doc} before={s.flush} run={testCampaign(team, c.id)} />{can && (left ? <Tip text={`Finish the ${left === 1 ? "open row" : `${left} open rows`} first`}><span tabIndex={0} className="rounded-control">{go}</span></Tip> : go)}
      </PageHeader>
      <Scroll><div className="flex flex-col gap-4">
        {error && <Notice text={error} />}{c.problem && <Notice tone="amber" text={c.problem} />}
        {c.state === "asked" && c.ask && <Notice tone="amber" text={`${c.ask.byId === myId ? "You" : (c.ask.by ?? "Someone who left")} asked ${c.ask.of ?? "an admin"} to approve this on ${new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(c.ask.at)}.${c.ask.note ? ` “${c.ask.note}”` : ""}`}><span className="flex gap-2">{admin && <ButtonLink size="small" kind="primary" href={`/app/campaigns/${c.id}/review`}>Review</ButtonLink>}{(admin || c.ask.byId === myId) && <Button size="small" disabled={busy} onClick={() => void take()}>{c.ask.byId === myId ? "Take it back" : "Send it back"}</Button>}</span></Notice>}
        {c.state === "scheduled" && <Scheduled c={c} busy={busy} onStop={() => setAsks("cancel")} onNow={() => void act(async () => { await call("campaigns.unschedule", { team, id: c.id }); campaignsChanged(); toast({ text: "Stopped. Nothing was sent." }); })} />}
        <Card>
          {row("to", "To", now.segment ? <><span className="font-medium text-fg">{segments?.find((x) => x.id === now.segment)?.name ?? c.segment?.name}</span> · {reach}{(() => { const t = topics?.find((x) => x.id === now.topic); return t ? <span className="block text-meta">Topic: {t.name}</span> : null; })()}</> : c.segment?.gone ? "Its segment was deleted. Choose another one." : "Nobody chosen yet", (
            <div className="flex flex-col gap-4">{segments && !segments.length ? <div className="flex flex-wrap items-center gap-3"><p className="text-fg-2">You need a segment first.</p><ButtonLink size="small" href="/app/segments?new=1">New segment</ButtonLink></div> : <Label label="Segment" note={reach && <span role="status">{reach}{!counting && a.counted && others > 0 ? `. ${people(others)} ${others === 1 ? "hasn’t" : "haven’t"} agreed, ${others === 1 ? "has" : "have"} stopped, or turned this topic off.` : "."}</span>}><div className="flex flex-wrap items-center gap-2"><Combobox label="Segment" placeholder="Choose a segment" value={now.segment} options={segments?.map((x) => ({ id: x.id, title: x.name, note: x.counted ? `${n(x.may)} of ${n(x.people)} agreed to email` : "Counting…" }))} onChange={(v) => s.change({ segment: v }, true)} className="w-70" /><ButtonLink size="small" kind="ghost" icon="plus" href="/app/segments?new=1">New segment</ButtonLink></div></Label>}
              {topics && topics.length > 0 && <Label label="Topic" note="People who turned this topic off are left out."><Select label="Topic" value={now.topic ?? ""} options={["", ...topics.map((t) => t.id as string)]} title={(v) => topics.find((t) => t.id === v)?.name ?? "No topic"} onChange={(v) => s.change({ topic: v || null }, true)} /></Label>}</div>), "Choose")}
          {row("from", "From", now.from ? <><span className="font-medium text-fg">{now.from.name}</span> &lt;{now.from.address}&gt;{now.replyTo && <span className="block text-meta">Replies go to {now.replyTo}</span>}</> : "Nobody chosen yet", <From now={now} options={addresses?.addresses} onChange={s.change} admin={admin} />, "Choose")}
          {row("subject", "Subject", now.subject ? <><Told text={now.subject} />{now.preview && <span className="block text-meta">Then: <Told text={now.preview} /></span>}</> : "Not written yet", (
            <div className="flex flex-col gap-4"><Label label="Subject" note={now.subject.length > 150 ? <span className="text-red">Keep it under 150 characters.</span> : now.subject.length >= 60 ? <span role="status">{now.subject.length} of 150. Long subjects get cut off on phones.</span> : undefined}><LineWords boxed label="Subject" value={now.subject} onChange={(subject) => { if (subject.length <= 150) s.change({ subject }); }} /></Label><Label label="Preview text" note="Shown after the subject in most inboxes."><LineWords boxed label="Preview text" value={now.preview} onChange={(preview) => { if (preview.length <= 200) s.change({ preview }); }} /></Label></div>), "Write it")}
          <div className="flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3"><Icon name={done.email ? "circle-check" : "circle"} size={15} label={done.email ? "Settled" : "Open"} className={cx("mt-0.5", done.email ? "text-sage" : "text-fg-3")} /><h2 className="w-16 shrink-0 font-medium">Email</h2><div className="min-w-0 flex-1 basis-56 text-fg-2">{html ? <><EmailThumb html={html} />{!done.email && <p className="mt-2 text-amber">Something in it still needs fixing.</p>}</> : "Not written yet"}</div>{can && <Button size="small" kind={c.doc ? "secondary" : "primary"} onClick={() => void act(async () => { await s.flush(); router.push(`/app/campaigns/${c.id}/edit`); })}>{c.doc ? "Edit the email" : "Write the email"}</Button>}</div>
          {row("when", "When", now.when ? (now.when.at ? atWords(now.when.at, now.when.zone) : "As soon as it is approved") : "Not chosen", <WhenPick value={now.when} onChange={(when) => s.change({ when }, true)} />, "Choose")}
        </Card>
      </div></Scroll>
      <Confirm open={asks === "delete"} title="Delete this draft?" text="It can’t be brought back." onClose={() => setAsks(null)} actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { await call("campaigns.remove", { team, id: c.id }); refresh("campaigns.list"); router.push("/app/campaigns"); toast({ text: "Deleted the draft." }); }) }]} />
      <Confirm open={asks === "cancel"} title="Cancel the schedule?" text="It becomes a draft again. Sending it later needs a new yes." cancel="Keep it" onClose={() => setAsks(null)} actions={[{ title: "Cancel the schedule", onClick: () => void act(async () => { await call("campaigns.unschedule", { team, id: c.id }); campaignsChanged(); toast({ text: "The schedule is cancelled. It’s a draft again." }); }) }]} />
      <Rename open={names} value={now.name} what="campaign" onClose={() => setNames(false)} onSave={async (name) => { s.change({ name }, true); }} />
    </FieldWords>
  );
}
/** Words with fields, as a reader would say them. */
const Told = ({ text }: { text: string }) => <span className="text-fg">{text.split(/(\{\{[^{}]*\}\})/).map((p, i) => { const f = p.match(/^\{\{\s*([\w.]+)\s*(?:\|([^{}]*))?\}\}$/); return f ? <span key={i} className="rounded-tiny bg-lime-soft px-1 text-sage">{f[2]?.trim() || f[1]}</span> : p; })}</span>;

function From({ now, options, onChange, admin }: { now: { from: Campaign["from"]; replyTo: string }; options: { name: string; address: string }[] | undefined; onChange: (p: Save, soon?: boolean) => void; admin: boolean }) {
  const [reply, setReply] = useState(now.replyTo), [name, setName] = useState(now.from?.name ?? ""), bad = reply.trim() !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reply.trim());
  if (!options) return <p className="text-fg-2">Loading your addresses…</p>;
  if (!options.length) return <div className="flex flex-wrap items-center gap-3"><p className="text-fg-2">{admin ? "There’s no address to send from yet." : "There’s no address to send from yet. An admin adds one in Settings, Sending."}</p>{admin && <ButtonLink size="small" href="/app/settings/sending">Set up sending</ButtonLink>}</div>;
  return (
    <div className="flex flex-col gap-4">
      <Label label="Address"><Select label="Address" className="w-full" value={now.from?.address ?? ""} options={[...new Set([now.from?.address ?? "", ...options.map((o) => o.address)])].filter((x, i) => x || i === 0 && !now.from)} title={(x) => x || "Choose an address"} onChange={(address) => { const o = options.find((x) => x.address === address); if (o) { const called = name.trim() || o.name; setName(called); onChange({ from: { name: called, address } }, true); } }} /></Label>
      <Label label="Name people see"><Field label="Name people see" maxLength={60} value={name} error={now.from && !name.trim() ? "Add a name first." : undefined} onChange={(v) => { setName(v); if (now.from && v.trim()) onChange({ from: { name: v.trim(), address: now.from.address } }); }} /></Label>
      <Label label="Replies go to" note="Left empty, they go to the address above."><Field label="Replies go to" type="email" placeholder="you@example.com" value={reply} error={bad ? "That doesn’t look like an email address." : undefined} onChange={(v) => { setReply(v); if (!v.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())) onChange({ replyTo: v.trim() || null }); }} /></Label>
    </div>
  );
}

/** Between the yes and its time. In the last minute the button acts at once, since a question would cost the time to stop. */
function Scheduled({ c, busy, onStop, onNow }: { c: Campaign; busy: boolean; onStop: () => void; onNow: () => void }) {
  const left = Math.ceil(((c.sendAt ?? 0) - useNow(true)) / 1000), soon = left <= 60, to = people(c.yes?.people ?? c.audience.people);
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-control bg-blue-soft px-3 py-2.5 text-blue"><Icon name={soon ? "timer" : "clock"} size={14} /><span className="min-w-0 flex-1 basis-56">{soon ? (left > 0 ? `Sending to ${to} in ${left} ${left === 1 ? "second" : "seconds"}.` : `Starting to send to ${to}…`) : `Goes out ${atWords(c.sendAt!, c.when?.zone)}, to about ${to}.`}{c.yes?.by && !soon && ` Approved by ${c.yes.by}.`}</span>{left > 0 && <Button size="small" disabled={busy} onClick={soon ? onNow : onStop}>{soon ? "Stop" : "Cancel the schedule"}</Button>}</div>
  );
}

export function Rename({ open, value, what, onSave, onClose }: { open: boolean; value: string; what: string; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  return open ? <RenameSheet value={value} what={what} onSave={onSave} onClose={onClose} /> : null;
}
function RenameSheet({ value, what, onSave, onClose }: { value: string; what: string; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(value), { busy, error, act } = useAct();
  return <Sheet open title={`Rename this ${what}`} width="max-w-[380px]" onClose={onClose} onSubmit={() => void act(async () => { await onSave(name.trim()); onClose(); })} footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || !name.trim()}>{busy ? "Saving…" : "Rename"}</Button></>}><div className="flex flex-col gap-2">{error && <Notice text={error} />}<Field label="Name" maxLength={100} value={name} onChange={setName} focus /></div></Sheet>;
}
