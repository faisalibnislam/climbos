"use client";
// Bookings made in Meetrao, and the kinds of meeting people can book.
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { Button, ButtonLink, Card, Copy, Empty, Notice, PageHeader, Row, Scroll, Segmented, Tabs, Tag, Waiting } from "@/ui/kit";
import { Peek } from "@/ui/peek";
import { Failed } from "@/ui/states";
import { toast } from "@/ui/toast";
import { useApp } from "../app";
import { Composer } from "../crm/history";
import { NewRecord } from "../crm/new";
import { ConnectionButton, NeedsPartner } from "./connect";

type Booking = Answer<"meetings.list">["items"][number];
const WHEN = [{ id: "upcoming", title: "Upcoming" }, { id: "open", title: "How did it go?" }, { id: "past", title: "Past" }] as const;
const at = (n: number, zone?: string) => { try { return new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: zone || undefined }).format(n); } catch { return new Date(n).toLocaleString(); } };
function State({ b }: { b: Booking }) { return b.state === "cancelled" ? <Tag tone="red" text="Cancelled" /> : b.outcome === "held" ? <Tag text="Happened" /> : b.outcome === "missed" ? <Tag tone="amber" text="Didn’t come" /> : b.moves > 0 ? <Tag tone="amber" text="Moved" /> : <Tag tone="blue" text="Booked" />; }

export function MeetingsPage() {
  const types = useSearchParams().get("tab") === "types";
  return <><PageHeader title="Meetings" subtitle="Bookings from Meetrao, on the right person" tabs={<Tabs value={types ? "types" : "bookings"} tabs={[{ id: "bookings", title: "Bookings", href: "/app/meetings" }, { id: "types", title: "Meeting types", href: "/app/meetings?tab=types" }]} />}><ConnectionButton product="meetrao" /></PageHeader><NeedsPartner product="meetrao">{types ? <Types /> : <Bookings />}</NeedsPartner></>;
}
function Bookings() {
  const [show, setShow] = useState<(typeof WHEN)[number]["id"]>("upcoming");
  return <div className="flex min-h-0 flex-1 flex-col"><div className="px-gutter py-3"><Segmented label="Which bookings" value={show} options={WHEN} onChange={setShow} /></div><List key={show} show={show} /></div>;
}
function List({ show }: { show: (typeof WHEN)[number]["id"] }) {
  const { team } = useApp(), { data, error } = useData("meetings.list", { team, when: show, most: 50 }, 60_000), [rest, setRest] = useState<Booking[]>([]), [next, setNext] = useState<number | null | undefined>(undefined), [open, setOpen] = useState<string | null>(null), { busy, error: failed, act } = useAct();
  if (error) return <div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("meetings.list")} /></div>; if (!data) return <Waiting text="Loading bookings" />;
  const items = [...data.items, ...rest.filter((r) => !data.items.some((d) => d.id === r.id))], more = next === undefined ? data.next : next, i = items.findIndex((b) => b.id === open);
  if (!items.length) return show === "upcoming" ? <Empty icon="calendar" title="Nothing booked ahead" text="When someone books a meeting, it shows here and on that person." /> : show === "open" ? <Empty icon="circle-check" title="All caught up" text="Meetings that are over wait here until you say how they went." /> : <Empty icon="calendar" title="No past bookings" text="Meetings from the last 30 days and later show here." />;
  return (
    <div className="flex min-h-0 flex-1"><div className="min-h-0 min-w-0 flex-1 overflow-y-auto border-t border-line">{failed && <div className="p-4"><Notice text={failed} /></div>}
      <ul>{items.map((b) => <li key={b.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-gutter py-2.5 hover:bg-hover"><button type="button" onClick={() => setOpen(b.id)} className="flex min-w-0 flex-1 basis-60 flex-wrap items-baseline gap-x-4 text-left"><span className="w-44 shrink-0 tabular-nums">{at(b.startsAt)}</span><span className="min-w-0 flex-1 basis-40 truncate"><span className="font-medium">{b.name || b.email}</span><span className="text-fg-2"> · {b.type}</span></span></button><State b={b} />{b.open && <Went b={b} />}</li>)}</ul>
      {more !== null && <div className="flex justify-center p-4"><Button disabled={busy} onClick={() => void act(async () => { const p = await call("meetings.list", { team, when: show, after: more, most: 50 }); setRest((r) => [...r, ...p.items]); setNext(p.next); })}>{busy ? "Loading…" : "Show more"}</Button></div>}</div>
      <Peek open={i >= 0} title={items[i]?.name || items[i]?.email || "Booking"} onClose={() => setOpen(null)} onPrev={i > 0 ? () => setOpen(items[i - 1]!.id) : undefined} onNext={i >= 0 && i < items.length - 1 ? () => setOpen(items[i + 1]!.id) : undefined}>{items[i] && <One key={items[i]!.id} b={items[i]!} />}</Peek></div>
  );
}
function Went({ b }: { b: Booking }) {
  const { team } = useApp(), { busy, act } = useAct(), mark = (outcome: "held" | "missed") => void act(async () => { await call("meetings.mark", { team, id: b.id, outcome }); refresh("meetings.list", "meetings.get", "happenings.list"); toast({ text: outcome === "held" ? "Marked as happened." : "Marked as missed." }); });
  return <span className="flex gap-2"><Button size="small" disabled={busy} onClick={() => mark("held")}>It happened</Button><Button size="small" disabled={busy} onClick={() => mark("missed")}>They didn’t come</Button></span>;
}
function One({ b }: { b: Booking }) {
  const [adds, setAdds] = useState(false), mine = Intl.DateTimeFormat().resolvedOptions().timeZone, person = b.person ? { id: b.person, kind: "person" as const, title: b.name || b.email } : null;
  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center gap-2"><State b={b} /><span className="text-fg-2">{b.type} · {b.minutes} minutes</span></div>
      <dl className="flex flex-col gap-3"><div><dt className="text-meta text-fg-2">Your time</dt><dd>{at(b.startsAt)}</dd></div>{b.zone && b.zone !== mine && <div><dt className="text-meta text-fg-2">Their time ({b.zone.replace(/_/g, " ")})</dt><dd>{at(b.startsAt, b.zone)}</dd></div>}<div><dt className="text-meta text-fg-2">Email</dt><dd className="flex items-center gap-2 break-all">{b.email}<Copy text={b.email} /></dd></div>{b.url ? <div><dt className="text-meta text-fg-2">Join</dt><dd className="flex items-center gap-2"><a href={b.url} target="_blank" rel="noreferrer" className="truncate text-sage hover:underline">{b.url}</a><Copy text={b.url} /></dd></div> : b.place && <div><dt className="text-meta text-fg-2">Where</dt><dd>{b.place}</dd></div>}{b.answers.map((a, n) => <div key={n}><dt className="text-meta text-fg-2">{a.question}</dt><dd className="whitespace-pre-wrap">{a.value || "No answer"}</dd></div>)}</dl>
      {b.problem && <Notice tone="amber" text={b.problem} />}{b.open && <Went b={b} />}
      <div className="flex flex-wrap gap-2">{person && <ButtonLink href={`/app/people/${person.id}`} icon="user">Open {person.title}</ButtonLink>}<Button icon="plus" onClick={() => setAdds(true)}>New deal</Button></div>
      <NewRecord kind={adds ? "deal" : null} start={person ? { person } : undefined} onClose={() => setAdds(false)} />
      {person && <Composer about={{ kind: "person", id: person.id }} start="task" />}
      <p className="text-meta text-fg-2">Booking {b.reference}. Move or cancel it in Meetrao.</p>
    </div>
  );
}
function Types() {
  const { team } = useApp(), { data, error } = useData("meetings.types", { team });
  if (error) return <div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("meetings.types")} /></div>; if (!data) return <Waiting text="Loading meeting types" />;
  if (!data.length) return <Empty icon="calendar" title="No meeting types in Meetrao yet" text="Make one in Meetrao and it shows up here." />;
  return <Scroll><Card>{data.map((t) => <Row key={t.id} title={t.name} note={[`${t.minutes} minutes`, t.place, t.about].filter(Boolean).join(" · ")}>{!t.on ? <Tag text="Off" /> : t.link ? <Copy text={t.link} label="Copy the link" /> : <span className="text-meta text-fg-2">Add your booking page under Connection to share it</span>}</Row>)}</Card></Scroll>;
}
