"use client";
// Who may be emailed, and about what: the topics people choose from, the postal address under every email, and the stop list.
import { useEffect, useRef, useState } from "react";
import { call, Problem, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day, plural } from "@/lib/format";
import { Button, Card, Confirm, Field, IconButton, Menu, Notice, Row, Sheet, Tag, TextArea, Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { toast } from "@/ui/toast";
import { manages, useApp } from "../app";
import { saveCsv } from "../campaigns/data";
import { Label } from "../campaigns/parts";

type Topic = Answer<"consent.topics">[number];
export function Consent() {
  const { team, role } = useApp(), admin = manages(role), { data: s, error } = useData("consent.settings", { team });
  if (error) return <Failed text={error.message} onAgain={() => refresh("consent.settings")} />;
  if (!s) return <Waiting text="Loading your consent settings" />;
  return <>{!admin && <Notice tone="amber" text="You can look and add to the stop list. Only an admin can change the rest." />}<Postal value={s.postal} admin={admin} /><Topics admin={admin} /><Stops count={s.stopped} /><Log admin={admin} /></>;
}

function Postal({ value, admin }: { value: string; admin: boolean }) {
  const { team } = useApp(), [text, setText] = useState(value), [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined), waits = useRef<string | null>(null);
  const flush = async () => { clearTimeout(timer.current); const next = waits.current; if (next === null) return; waits.current = null; setSaid({ text: "Saving…" }); try { await call("consent.save", { team, postal: next }); setSaid({ text: "Saved" }); refresh("consent.settings", "sending.get", "campaigns.review"); } catch (e) { setSaid({ text: e instanceof Problem ? e.message : "That wasn’t saved. Change it again.", bad: true }); } }, last = useRef(flush);
  useEffect(() => { last.current = flush; });
  useEffect(() => () => { void last.current(); }, []);
  return <Card title="Postal address" note="Stands at the bottom of every campaign. The law asks for it, so nothing goes out without one." action={said && <span role="status" className={said.bad ? "text-meta text-red" : "text-meta text-fg-2"}>{said.text}</span>}><div className="p-4"><TextArea label="Postal address" rows={3} maxLength={300} disabled={!admin} placeholder={"Company name\nStreet and number\nCity, postcode, country"} value={text} onChange={(v) => { setText(v); waits.current = v; setSaid(null); clearTimeout(timer.current); timer.current = setTimeout(() => void last.current(), 800); }} /></div></Card>;
}

function Topics({ admin }: { admin: boolean }) {
  const { team } = useApp(), { data, error } = useData("consent.topics", { team }), [open, setOpen] = useState<Topic | "new" | null>(null), [asks, setAsks] = useState<Topic | null>(null), { busy, error: failed, act } = useAct();
  return (
    <Card title="Topics" note="What people can turn on and off themselves, from the link at the bottom of every email." action={admin && <Button size="small" icon="plus" onClick={() => setOpen("new")}>Add a topic</Button>}>
      {(failed || error) && <div className="p-4">{failed ? <Notice text={failed} /> : <Failed text={error!.message} onAgain={() => refresh("consent.topics")} />}</div>}
      {!data ? !error && <Waiting text="Loading topics" className="p-4" /> : !data.length ? <p className="px-4 py-3 text-fg-2">No topics yet. People can then only unsubscribe from everything.</p> :
        <ul className="divide-y divide-line">{data.map((t) => <li key={t.id} className="flex items-center gap-3 px-4 py-2.5"><div className="min-w-0 flex-1"><p className="flex flex-wrap items-center gap-2 font-medium">{t.name}{t.first && <Tag text="Chosen for new campaigns" />}</p>{t.about && <p className="text-meta text-fg-2">{t.about}</p>}</div>{admin && <Menu trigger={<IconButton name="ellipsis" title={`More for ${t.name}`} kind="ghost" />} items={[{ title: "Change", icon: "pen", onClick: () => setOpen(t) }, { title: "Choose for new campaigns", icon: "check", disabled: t.first || busy, onClick: () => void act(async () => { await call("consent.changeTopic", { team, id: t.id, name: t.name, about: t.about, first: true }); refresh("consent.topics"); }) }, { title: "Delete…", icon: "trash", danger: true, onClick: () => setAsks(t) }]} />}</li>)}</ul>}
      {open && <TopicSheet topic={open === "new" ? null : open} onClose={() => setOpen(null)} />}
      <Confirm open={asks !== null} title={`Delete the topic ${asks?.name}?`} text="People can’t turn it on or off any more. Those who turned it off get other emails as before." onClose={() => setAsks(null)} actions={[{ title: "Delete", danger: true, onClick: () => { const t = asks!; void act(async () => { await call("consent.removeTopic", { team, id: t.id }); refresh("consent.topics", "campaigns.get"); }); } }]} />
    </Card>
  );
}
function TopicSheet({ topic, onClose }: { topic: Topic | null; onClose: () => void }) {
  const { team } = useApp(), [name, setName] = useState(topic?.name ?? ""), [about, setAbout] = useState(topic?.about ?? ""), { busy, error, act } = useAct();
  return <Sheet open title={topic ? "Change this topic" : "Add a topic"} width="max-w-[440px]" onClose={onClose} onSubmit={() => void act(async () => { if (topic) await call("consent.changeTopic", { team, id: topic.id, name: name.trim(), about: about.trim() }); else await call("consent.addTopic", { team, name: name.trim(), about: about.trim() }); refresh("consent.topics"); onClose(); })} footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || !name.trim()}>{busy ? "Saving…" : topic ? "Save" : "Add topic"}</Button></>}><div className="flex flex-col gap-4">{error && <Notice text={error} />}<Label label="Name"><Field label="Name" placeholder="Product news" maxLength={60} value={name} onChange={setName} focus /></Label><Label label="What they get" note="People read this when they choose."><Field label="What they get" placeholder="New features, about once a month" maxLength={200} value={about} onChange={setAbout} /></Label></div></Sheet>;
}

function Stops({ count }: { count: number }) {
  const { team } = useApp(), [items, setItems] = useState<Answer<"consent.stopList">["items"]>(), [next, setNext] = useState<string | null>(null), [adds, setAdds] = useState(false), { busy, error, act } = useAct();
  const load = (cursor?: string) => act(async () => { const p = await call("consent.stopList", { team, cursor }); setItems((was) => [...(cursor ? (was ?? []) : []), ...p.items]); setNext(p.next); });
  return (
    <Card title="Stop list" note={`${count >= 10_000 ? "More than 10,000 addresses" : plural(count, "address", "addresses")} that never get email from you. Nobody in the team can take one off; only the person can.`} action={<Button size="small" icon="plus" onClick={() => setAdds(true)}>Add addresses</Button>}>
      {error && <div className="p-4"><Failed text={error} onAgain={() => void load()} /></div>}
      {!items ? <div className="px-4 py-3"><Button size="small" disabled={busy || !count} onClick={() => void load()}>{busy ? "Loading…" : count ? "Show the list" : "It’s empty"}</Button></div> : <><ul className="max-h-96 divide-y divide-line overflow-y-auto">{items.map((x) => <li key={x.email} className="flex flex-wrap items-baseline justify-between gap-x-4 px-4 py-2"><span className="min-w-0 break-all">{x.email}</span><span className="text-meta text-fg-2">{x.source ? `${x.source}, ` : ""}{day(x.at)}</span></li>)}</ul>{next && <div className="border-t border-line px-4 py-3"><Button size="small" disabled={busy} onClick={() => void load(next)}>{busy ? "Loading…" : "Show more"}</Button></div>}</>}
      {adds && <AddStops onClose={() => setAdds(false)} onDone={() => { refresh("consent.settings"); if (items) void load(); }} />}
    </Card>
  );
}
function AddStops({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { team } = useApp(), [text, setText] = useState(""), [sure, setSure] = useState(false), [wrong, setWrong] = useState<string[]>([]), { busy, error, act } = useAct(), all = [...new Set(text.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))], many = plural(all.length, "address", "addresses");
  return (
    <Sheet open title="Add to the stop list" width="max-w-[480px]" onClose={onClose} onSubmit={() => { if (all.length && all.length <= 500) setSure(true); }} footer={<><Button disabled={busy} onClick={onClose}>{wrong.length ? "Close" : "Cancel"}</Button><Button type="submit" kind="primary" disabled={busy || !all.length || all.length > 500}>{busy ? "Adding…" : all.length ? `Add ${many}…` : "Add"}</Button></>}>
      <div className="flex flex-col gap-3">{error && <Notice text={error} />}{wrong.length > 0 && <Notice tone="amber" text={`${plural(wrong.length, "line isn’t an email address", "lines aren’t email addresses")}. They’re still below.`} />}
        <Label label="Email addresses" note={all.length > 500 ? <span className="text-red">Add 500 at a time. This is {all.length}.</span> : "One on each line, or with commas between them."}><TextArea label="Email addresses" rows={8} value={text} onChange={setText} /></Label></div>
      <Confirm open={sure} title={`Never email ${all.length === 1 ? all[0] : many} again?`} text="You can’t take an address off this list. Only the person can, from a link in an older email." onClose={() => setSure(false)} actions={[{ title: `Add ${many}`, danger: true, onClick: () => void act(async () => { const r = await call("consent.addStops", { team, emails: all }); onDone(); if (r.added) toast({ text: `Added ${plural(r.added, "address", "addresses")}.` }); if (r.wrong.length) { setWrong(r.wrong); setText(r.wrong.join("\n")); } else onClose(); }) }]} />
    </Sheet>
  );
}
function Log({ admin }: { admin: boolean }) {
  const { team } = useApp(), { busy, error, act } = useAct(), save = (state: "agreed" | "stopped", name: string) => act(async () => { toast({ text: "Making the file…" }); await saveCsv(name, (cursor) => call("consent.log", { team, state, cursor })); });
  return <Card title="Proof of consent" note="Who agreed or stopped, how, and when. Keep it for when someone asks.">{error && <div className="p-4"><Notice text={error} /></div>}<div className="flex flex-wrap gap-2 px-4 py-3"><Button icon="download" disabled={!admin || busy} onClick={() => void save("agreed", "Agreed to email")}>Export who agreed</Button><Button icon="download" disabled={!admin || busy} onClick={() => void save("stopped", "Stopped email")}>Export who stopped</Button>{!admin && <p className="w-full text-meta text-fg-2">An admin can export these.</p>}</div></Card>;
}
