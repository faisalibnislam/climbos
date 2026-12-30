"use client";
// The team's own addresses: where shared reports open, and where its emails come from. Each works once the DNS records it needs are found.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { type Answer, call, refresh, useAct, useData } from "@/lib/call";
import { Button, Card, Confirm, Copy, Field, Notice, Pad, Row, Tag, Waiting } from "@/ui/kit";
import { useApp } from "./app";

type Team = Answer<"teams.get">;
type Dns = { type: string; name: string; value: string; priority?: number; /** Whether it was found, where that is known for each. */ found?: boolean };
const Line = ({ what, text }: { what: string; text: string }) => <div className="flex items-start gap-2"><p className="min-w-0 flex-1 pt-1.5"><span className="block text-meta text-fg-2">{what}</span><span data-selectable className="block break-all font-mono text-meta">{text}</span></p><Copy text={text} label={`Copy ${what.toLowerCase()}`} kind="ghost" /></div>;
/** The records to set where the domain is managed, each part with a button that copies it. */
const Records = ({ all }: { all: Dns[] }) => all.map((r) => (
  <Pad key={`${r.type} ${r.name} ${r.value}`} className="flex flex-col gap-1">
    <p className="flex min-h-5.5 flex-wrap items-center gap-2 font-medium">{r.type}{r.priority !== undefined && <span className="font-normal text-fg-2">Priority {r.priority}</span>}{r.found !== undefined && <Tag text={r.found ? "Found" : "Not found yet"} tone={r.found ? "green" : "gray"} />}</p>
    <Line what="Name" text={r.name} /><Line what="Value" text={r.value} />
  </Pad>
));
function AddressForm({ label, placeholder, action = "Add", busy, error, fits, onAdd, children }: { label: string; placeholder: string; action?: string; busy: boolean; error: string | null; fits: (typed: string) => boolean; onAdd: (typed: string) => void; children?: ReactNode }) {
  const [typed, setTyped] = useState("");
  return (
    <Pad className="flex flex-col gap-3">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!busy && fits(typed)) onAdd(typed.trim()); }}><Field label={label} placeholder={placeholder} spellCheck={false} value={typed} onChange={setTyped} /><Button type="submit" disabled={busy || !fits(typed)}>{action}</Button>{children}</form>
      {busy && <Waiting text="Setting up the address" />}{error && <Notice text={error} />}
    </Pad>
  );
}

export function ReportAddress({ t, can }: { t: Team; can: boolean }) {
  const { team } = useApp(), { busy, error, act } = useAct(), [found, setFound] = useState<string | null>(null), { data: records } = useData("domain.records", t.domain ? { team } : null);
  const change = (h: string | null) => void act(async () => { await call("teams.setDomain", { team, host: h }); setFound(null); refresh("teams.get", "domain.records"); });
  if (!t.domain) return <Card title="Address of your reports" note="Shared reports then open on your domain, such as reports.example.com.">{can ? <AddressForm label="Address of your reports" placeholder="reports.example.com" busy={busy} error={error} fits={(x) => x.includes(".")} onAdd={change} /> : <Row title="Not set up" />}</Card>;
  return (
    <Card title="Address of your reports" note={t.domain.verified ? "New and existing report links open here." : "Add both records where you manage the domain, then check. Until then, links use climbos.app."}>
      <Row title={t.domain.host}><Tag text={t.domain.verified ? "Working" : "Waiting for DNS"} icon={t.domain.verified ? "circle-check" : "circle-exclamation"} tone={t.domain.verified ? "green" : "amber"} />{can && <Button kind="ghost" disabled={busy} onClick={() => change(null)}>Remove</Button>}</Row>
      {!t.domain.verified && can && <>
        {records && <Records all={records} />}
        <Pad className="flex flex-col gap-3"><Button className="self-start" disabled={busy} onClick={() => void act(async () => { const r = await call("domain.check", { team }); setFound(r.problem); refresh("teams.get"); })}>{busy ? "Checking…" : "Check now"}</Button>{(error ?? found) && <Notice tone={error ? "red" : "amber"} text={(error ?? found)!} />}</Pad>
      </>}
    </Card>
  );
}

/** After "Check now" climbOS looks once more by itself, 20 seconds later. */
const AGAIN = 22_000;
export function SendingAddress({ can, on }: { can: boolean; /** The branding is used. */ on: boolean }) {
  // While it waits, climbOS looks by itself, so this asks what it found.
  const { team } = useApp(), { data: s, error: lost } = useData("senders.get", { team }, (d) => (d && d.state !== "working" ? 30_000 : 0)), { busy, error, setError, act } = useAct(), [changing, setChanging] = useState(false), [leaving, setLeaving] = useState(false), /** Somebody looked, and the record wasn't there. */ [missed, setMissed] = useState(false), later = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(later.current), []);
  const add = (address: string) => void act(async () => { await call("sender.add", { team, address }); refresh("senders.get"); }).then((ok) => { if (ok) setChanging(false); });
  const check = () => void act(async () => { setMissed(false); const now = await call("sender.check", { team }); setMissed(now?.state === "proof" && !now.problem); refresh("senders.get"); clearTimeout(later.current); later.current = setTimeout(() => refresh("senders.get"), AGAIN); });
  const title = "Address your emails come from", form = (more: object = {}) => <AddressForm label={title} placeholder="reports@example.com" busy={busy} error={error} fits={(x) => /^\S+@\S+\.\S+$/.test(x.trim())} onAdd={add} {...more} />;
  if (s === undefined) return <Card title={title}>{lost ? <Pad><Notice text={lost.message} /></Pad> : <Pad><Waiting text="Looking for your address" /></Pad>}</Card>;
  if (!s) return <Card title={title} note="Emails to people outside climbOS then come from your domain, such as reports@example.com.">{can ? form() : <Row title="Not set up" />}</Card>;
  const works = s.state === "working";
  return (
    <Card title={title} note={s.state === "proof" ? `Step 1 of 2. Add this record where you manage the domain, then check. It shows that ${s.domain} is yours.` : s.state === "waiting" ? "Step 2 of 2. Add these records too, then check. Until they are found, emails come from climbOS’s address." : !works ? "Add these records where you manage the domain, then check. Until they are found, emails come from climbOS’s address." : on ? "Emails to people outside climbOS come from here." : "Emails come from here while your branding is on."}>
      <Row title={s.address}><Tag text={works ? "Working" : s.state === "broken" ? "Not working" : "Waiting for DNS"} icon={works ? "circle-check" : "circle-exclamation"} tone={works ? "green" : "amber"} />
        {can && <><Button kind="ghost" disabled={busy} aria-expanded={changing} onClick={() => { setError(null); setChanging(!changing); }}>{changing ? "Keep it" : "Change…"}</Button><Button kind="ghost" disabled={busy} onClick={() => setLeaving(true)}>Remove…</Button></>}</Row>
      {changing && form({ action: "Use it" })}
      {s.problem && <Pad><Notice tone="amber" text={s.problem} /></Pad>}
      {!works && can && <>
        <Records all={s.records.map((r) => ({ type: r.type, name: r.name, value: r.value, priority: r.priority, found: r.status ? r.status === "verified" : undefined }))} />
        <Pad className="flex flex-col gap-3"><Button className="self-start" disabled={busy} onClick={check}>{busy ? "Checking…" : "Check now"}</Button>{!changing && error && <Notice text={error} />}{missed && s.state === "proof" && !error && !busy && <Notice tone="amber" text="Not found yet. It can take an hour or more after you add it. climbOS keeps looking." />}</Pad>
      </>}
      {works && !changing && error && <Pad><Notice text={error} /></Pad>}
      <Confirm open={leaving} title={`Remove ${s.address}?`} text="Emails then come from climbOS’s address. To use it again you add its DNS records anew." actions={[{ title: "Remove", danger: true, onClick: () => void act(async () => { await call("sender.remove", { team }); refresh("senders.get"); }) }]} onClose={() => setLeaving(false)} />
    </Card>
  );
}
