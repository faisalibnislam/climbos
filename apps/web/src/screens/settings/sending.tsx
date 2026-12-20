"use client";
// Where the team's email comes from: its own domain, the addresses people see, and why sending stopped when it did.
import { useEffect, useRef, useState } from "react";
import { call, Problem, refresh, useAct, useData, type Answer } from "@/lib/call";
import { when } from "@/lib/format";
import { Button, Card, Confirm, Copy, Field, IconButton, Meter, Notice, Row, Tag, Tip, Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { toast } from "@/ui/toast";
import { manages, useApp } from "../app";

type Settings = Answer<"sending.get">;
type Domain = NonNullable<Settings["domain"]>;
const changed = () => refresh("sending.get", "sending.state", "sending.addresses", "campaigns.review"), email = (t: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t);
const STATE = { waiting: { text: "Waiting for your records", tone: "amber" }, verified: { text: "Works", tone: "green" }, failed: { text: "Something is wrong", tone: "red" } } as const, FOUND = { found: { text: "Found", tone: "green" }, waiting: { text: "Not found yet", tone: "amber" }, wrong: { text: "Wrong value", tone: "red" } } as const;

export function Sending() {
  const { team, role } = useApp(), admin = manages(role), [waits, setWaits] = useState(false), { data: s, error } = useData("sending.get", { team }, waits ? 10_000 : 60_000);
  useEffect(() => setWaits(s?.domain?.state === "waiting"), [s?.domain?.state]);
  const { busy, error: failed, act } = useAct(), [asks, setAsks] = useState<"resume" | null>(null);
  if (error) return <Failed text={error.message} onAgain={() => refresh("sending.get")} />;
  if (!s) return <Waiting text="Loading your sending settings" />;
  return (
    <>
      {!admin && <Notice tone="amber" text="You can look, but only an admin can change these." />}{failed && <Notice text={failed} />}
      {!s.ready && <Notice tone="amber" text="Email isn’t connected for climbOS yet. You can write campaigns already; they go out once it is." />}
      {s.paused && <Notice text={`Sending is paused: too many ${s.paused.why === "bounced" ? "emails bounced" : "people marked email as spam"}. Take out the addresses that caused it before you go on, or inboxes start to refuse you.`}>{admin && <Button size="small" disabled={busy} onClick={() => setAsks("resume")}>Go on sending…</Button>}</Notice>}
      {!s.domain ? <AddDomain admin={admin} ready={s.ready} /> : <DomainCard d={s.domain} admin={admin} />}
      {s.domain?.state === "verified" && <Addresses key={s.domain.name} s={s} domain={s.domain.name} admin={admin} />}
      {s.domain && <Card title="Today" note="A new domain starts low and may send more as inboxes learn to trust it. What doesn’t fit today goes out tomorrow."><div className="flex flex-col gap-2 px-4 py-3"><p className="tabular-nums">{s.today.used.toLocaleString()} of {s.today.most.toLocaleString()} emails sent</p><Meter value={s.today.used} total={s.today.most} label="Emails sent today" /></div></Card>}
      {s.domain?.state === "verified" && s.addresses.length > 0 && <Card><Row title="Send yourself a test" note="One email to your own address, from your first address."><Button icon="paper-plane" disabled={busy || !s.ready} onClick={() => void act(async () => { await call("sending.test", { team }); toast({ text: "Test sent. Look in your inbox." }); })}>{busy ? "Sending…" : "Send me a test"}</Button></Row></Card>}
      <Confirm open={asks === "resume"} title="Go on sending?" text="The count of bounces and spam marks starts again. Campaigns that were stopped by this go on when you resume them. It pauses again if it goes wrong again." onClose={() => setAsks(null)} actions={[{ title: "Go on sending", onClick: () => void act(async () => { await call("sending.resume", { team }); changed(); toast({ text: "Sending is on again." }); }) }]} />
    </>
  );
}

function AddDomain({ admin, ready }: { admin: boolean; ready: boolean }) {
  const { team } = useApp(), [name, setName] = useState(""), { busy, error, act } = useAct();
  return (
    <Card title="Your sending domain" note="Email goes out from your own address. Use a part of your website’s address that you don’t use for normal mail, such as mail.example.com.">
      <form className="flex flex-col gap-3 p-4" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call("sending.addDomain", { team, name: name.trim() }); changed(); }); }}>{error && <Notice text={error} />}
        <div className="flex flex-wrap items-center gap-2"><Field label="Domain" placeholder="mail.example.com" maxLength={253} spellCheck={false} autoCapitalize="none" disabled={!admin || !ready} value={name} onChange={setName} className="!w-72 max-sm:!w-full" /><Button type="submit" kind="primary" disabled={!admin || !ready || busy || !name.trim()}>{busy ? "Adding…" : "Add domain"}</Button></div>
      </form>
    </Card>
  );
}
function DomainCard({ d, admin }: { d: Domain; admin: boolean }) {
  const { team } = useApp(), { busy, error, act } = useAct(), [asks, setAsks] = useState(false), done = d.state === "verified", [open, setOpen] = useState(!done);
  useEffect(() => setOpen(!done), [done]);
  return (
    <Card title={d.name} note={done ? "Email can go out from this domain." : "Add these records where your domain is managed. They’re usually found within an hour, sometimes after a day. This page looks again by itself."} action={<Tag {...STATE[d.state]} />}>
      {error && <div className="p-4"><Notice text={error} /></div>}
      {open && <ul className="divide-y divide-line">{d.records.map((r, i) => <li key={i} className="flex flex-col gap-1.5 px-4 py-3"><div className="flex items-center justify-between gap-3"><span className="font-medium">{r.type}{r.priority !== null && <span className="font-normal text-fg-2">, priority {r.priority}</span>}</span><Tag {...FOUND[r.state]} /></div>{[["Name", r.name], ["Value", r.value]].map(([k, v]) => <div key={k} className="grid grid-cols-[52px_1fr_auto] items-start gap-2"><span className="text-meta leading-7 text-fg-2">{k}</span><code className="min-w-0 break-all py-1 font-mono text-meta">{v}</code><Copy text={v!} label={`Copy the ${k!.toLowerCase()}`} /></div>)}</li>)}</ul>}
      <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3"><span className="mr-auto text-meta text-fg-2">{d.checkedAt ? `Looked ${when(d.checkedAt)}` : "Not looked yet"}</span>{done && <Button size="small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide the records" : "Show the records"}</Button>}{admin && <><Button size="small" icon="arrows-rotate" disabled={busy} onClick={() => void act(async () => { await call("sending.check", { team }); changed(); })}>{busy ? "Looking…" : "Look again"}</Button><Button size="small" disabled={busy} onClick={() => setAsks(true)}>Remove…</Button></>}</div>
      <Confirm open={asks} title={`Remove ${d.name}?`} text="No campaign or automation can send email until you add a domain again. Its sender addresses are removed too." onClose={() => setAsks(false)} actions={[{ title: "Remove domain", danger: true, onClick: () => void act(async () => { await call("sending.removeDomain", { team }); changed(); }) }]} />
    </Card>
  );
}

type Address = { name: string; address: string };
/** Saved by itself once every line is whole. */
function Addresses({ s, domain, admin }: { s: Settings; domain: string; admin: boolean }) {
  const { team } = useApp(), [list, setList] = useState<Address[]>(s.addresses.length ? s.addresses : [{ name: "", address: "" }]), [reply, setReply] = useState(s.replyTo ?? ""), [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined), waits = useRef<{ addresses: Address[]; replyTo: string | null } | null>(null), ours = (a: string) => { const at = a.trim().toLowerCase().split("@"); return email(a.trim()) && at[1] === domain; };
  const flush = async () => { clearTimeout(timer.current); const next = waits.current; if (!next) return; waits.current = null; setSaid({ text: "Saving…" }); try { await call("sending.save", { team, ...next }); setSaid({ text: "Saved" }); changed(); } catch (e) { setSaid({ text: e instanceof Problem ? e.message : "That wasn’t saved. Change it again.", bad: true }); } }, last = useRef(flush);
  useEffect(() => { last.current = flush; });
  useEffect(() => () => { void last.current(); }, []);
  const put = (l: Address[], r: string) => {
    setList(l); setReply(r); const whole = l.filter((a) => a.name.trim() || a.address.trim());
    if (whole.some((a) => !a.name.trim() || !ours(a.address)) || (r.trim() && !email(r.trim()))) { waits.current = null; clearTimeout(timer.current); setSaid({ text: "Not saved until every line is complete" }); return; }
    waits.current = { addresses: whole.map((a) => ({ name: a.name.trim(), address: a.address.trim().toLowerCase() })), replyTo: r.trim() || null }; setSaid(null); clearTimeout(timer.current); timer.current = setTimeout(() => void last.current(), 800);
  };
  return (
    <Card title="Who it comes from" note={`People see the name and the address. Each address ends in @${domain}.`} action={said && <span role="status" className={said.bad ? "text-meta text-red" : "text-meta text-fg-2"}>{said.text}</span>}>
      <div className="flex flex-col gap-3 p-4">
        {list.map((a, i) => <div key={i} className="flex items-start gap-2 max-sm:flex-wrap"><Field label={`Name ${i + 1}`} placeholder="Your team" maxLength={60} disabled={!admin} value={a.name} onChange={(name) => put(list.map((x, j) => (j === i ? { ...x, name } : x)), reply)} /><Field label={`Address ${i + 1}`} placeholder={`hello@${domain}`} maxLength={254} spellCheck={false} disabled={!admin} value={a.address} error={a.address.includes("@") && email(a.address.trim()) && !ours(a.address) ? `It has to end in @${domain}.` : undefined} onChange={(address) => put(list.map((x, j) => (j === i ? { ...x, address } : x)), reply)} />{admin && <IconButton name="xmark" title="Remove this address" kind="ghost" disabled={list.length === 1 && !a.name && !a.address} onClick={() => { const rest = list.filter((_, j) => j !== i); put(rest.length ? rest : [{ name: "", address: "" }], reply); }} />}</div>)}
        {admin && (list.length < 10 ? <Button size="small" icon="plus" className="self-start" onClick={() => setList([...list, { name: "", address: "" }])}>Add an address</Button> : <Tip text="10 is the most a team can have"><span tabIndex={0} className="self-start rounded-control"><Button size="small" icon="plus" disabled>Add an address</Button></span></Tip>)}
      </div>
      <Row title="Replies go to" note="An inbox someone reads. Left empty, replies go to the address itself."><Field label="Replies go to" type="email" placeholder="you@example.com" disabled={!admin} value={reply} error={reply.trim() && !email(reply.trim()) ? "That doesn’t look like an email address." : undefined} onChange={(r) => put(list, r)} className="!w-64 max-sm:!w-full" /></Row>
    </Card>
  );
}
