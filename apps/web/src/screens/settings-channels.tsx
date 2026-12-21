"use client";
// Settings > API and apps: posts to a Slack or Microsoft Teams channel when a grade drops or someone is mentioned.
import { useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { when } from "@/lib/format";
import { Button, Card, Confirm, Field, Menu, Notice, Pad, Picks, Row, Select, Sheet } from "@/ui/kit";
import { manages, useApp } from "./app";

type Channel = Answer<"channels.list">[number];
type Kind = Channel["kind"];
type Event = Channel["events"][number];
const KINDS: Kind[] = ["slack", "teams"];
const KIND_NAMES: Record<Kind, string> = { slack: "Slack", teams: "Microsoft Teams" };
const EVENTS: Event[] = ["grade.dropped", "mention"];
const EVENT_NAMES: Record<Event, string> = { "grade.dropped": "A site’s grade drops", mention: "Someone is mentioned in a comment" };
const DROPS = [5, 10, 15, 20];
const HOW: Record<Kind, string> = {
  slack: "In Slack, add the Incoming WebHooks app to a channel and paste its address. It starts with https://hooks.slack.com/.",
  teams: "In Teams, add the “Post to a channel when a webhook request is received” workflow to a channel and paste its address. Older Incoming Webhook addresses (webhook.office.com) still work until Microsoft turns them off.",
};
const lastOf = (c: Channel) => (c.last ? `${c.last.ok ? "Last post delivered" : `Last post failed: ${c.last.answer}`}, ${when(c.last.at)}` : "Nothing posted yet");

export function Channels() {
  const { team, role } = useApp(), can = manages(role), { data } = useData("channels.list", can ? { team } : null), { busy, error, act } = useAct();
  const [adds, setAdds] = useState(false), [removes, setRemoves] = useState<Channel | null>(null), [tested, setTested] = useState<string | null>(null);
  if (!can) return null;
  const change = (c: Channel, part: { events?: Event[]; drop?: number }) => act(async () => { await call("channels.change", { team, id: c.id, ...part }); refresh("channels.list"); });
  return (
    <Card title="Slack and Teams" action={<Button size="small" icon="plus" onClick={() => setAdds(true)}>Add a channel</Button>} note="Posts to a channel when a site’s grade drops or someone is mentioned. The address is encrypted and never shown again.">
      {data && !data.length && <Row title={<span className="text-fg-2">No channels yet</span>} />}
      {data?.map((c) => (
        <Row key={c.id} title={`${c.label} · ${KIND_NAMES[c.kind]}`} note={`${c.events.map((e) => (e === "grade.dropped" ? `Grade drops of ${c.drop}+ points` : "Mentions")).join(", ")}. ${tested === c.id ? "Test message sent. Check the channel." : lastOf(c)}`}>
          <Menu trigger={<Button disabled={busy}>Options</Button>} items={[
            { title: "Send a test message", onClick: () => void act(async () => { await call("channels.test", { team, id: c.id }); setTested(c.id); setTimeout(() => refresh("channels.list"), 4000); }) },
            null,
            ...EVENTS.map((e) => ({ title: EVENT_NAMES[e], on: c.events.includes(e), onClick: () => { const next = c.events.includes(e) ? c.events.filter((x) => x !== e) : [...c.events, e]; if (next.length) void change(c, { events: next }); } })),
            null,
            ...DROPS.map((d) => ({ title: `Drops of ${d} points or more`, on: c.drop === d, onClick: () => void change(c, { drop: d }) })),
            null,
            { title: "Remove…", danger: true, onClick: () => setRemoves(c) },
          ]} />
        </Row>
      ))}
      {error && <Pad><Notice text={error} /></Pad>}
      {adds && <NewChannel onClose={() => setAdds(false)} />}
      <Confirm open={Boolean(removes)} title={`Remove ${removes?.label ?? ""}?`} text="climbOS stops posting there. Remove the webhook in Slack or Teams too if nothing else uses it." actions={[{ title: "Remove", danger: true, onClick: () => void act(async () => { await call("channels.remove", { team, id: removes!.id }); refresh("channels.list"); }) }]} onClose={() => setRemoves(null)} />
    </Card>
  );
}

function NewChannel({ onClose }: { onClose: () => void }) {
  const { team } = useApp(), [kind, setKind] = useState<Kind>("slack"), [url, setUrl] = useState(""), [label, setLabel] = useState(""), [events, setEvents] = useState<Event[]>(EVENTS), [drop, setDrop] = useState(10), { busy, error, act } = useAct();
  const save = () => act(async () => { await call("channels.add", { team, kind, url: url.trim(), label: label.trim() || KIND_NAMES[kind], events, drop }); refresh("channels.list"); onClose(); });
  return (
    <Sheet open title="Add a channel" onClose={onClose} onSubmit={() => void save()} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !url.trim() || !events.length}>{busy ? "Adding…" : "Add"}</Button></>}>
      <div className="flex flex-col gap-4">
        <Row title="App"><Select label="App" value={kind} options={KINDS} title={(k) => KIND_NAMES[k]} onChange={setKind} /></Row>
        <p className="text-fg-2">{HOW[kind]}</p>
        <Field label="Webhook address" type="password" autoComplete="off" placeholder={kind === "slack" ? "https://hooks.slack.com/services/…" : "https://….logic.azure.com/workflows/…"} value={url} onChange={setUrl} spellCheck={false} autoCapitalize="none" />
        <Field label="Name" placeholder="Channel name, such as #web-team" value={label} onChange={setLabel} />
        <Row title="Post when"><Picks label="Post when" value={events} options={EVENTS} title={(e) => EVENT_NAMES[e]} onChange={(v) => setEvents(v as Event[])} /></Row>
        {events.includes("grade.dropped") && <Row title="Grade drop" note="Compared with the site’s previous test for the same audience."><Select label="Grade drop" value={drop} options={DROPS} title={(d) => `${d} points or more`} onChange={setDrop} /></Row>}
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}
