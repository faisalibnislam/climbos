"use client";
// The growth agent: what to do next, and whether it worked. A change to a website is followed until a test has looked. A segment, an email or an automation becomes a draft that a person reviews.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ideaTask } from "@climbos/engine";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day, DOLLAR, lower, money, plural } from "@/lib/format";
import { Button, ButtonLink, Card, Copy, Empty, Icon, Notice, Pad, PageHeader, Scroll, Select, Sheet, Tabs, Tag, TextArea, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { RuleWords } from "./campaigns/rules";

type Move = Answer<"growth.list">[number];
const cents = (dollars: number) => money(Math.max(0.01, dollars) * DOLLAR);

/** What is known about a change, without claiming more. */
function outcome(m: Move) {
  if (m.result === "fixed") return { tag: "It worked", tone: "green" as const, icon: "circle-check" as const, text: "climbOS measured the page, and the problem is gone." };
  if (m.result === "unseen") return { tag: "Not seen again", tone: "gray" as const, icon: "circle-check" as const, text: "No visitor met the problem this time. That is a good sign, but not proof." };
  return { tag: "Still there", tone: "amber" as const, icon: "circle-exclamation" as const, text: "Visitors met the problem again. Ask for new ideas to try it another way." };
}

/** Starts the test that looks whether it worked, after the price. */
function Measure({ m, onClose }: { m: Move; onClose: () => void }) {
  const { team } = useApp(), router = useRouter(), { data, error: failed } = useData("growth.measure", { team, id: m.id, go: false }), { busy, error, act } = useAct();
  const start = () => act(async () => { const r = await call("growth.measure", { team, id: m.id, go: true }); refresh("growth.list", "runs.list"); router.push(`/app/tests/${r.uuid}`); });
  return (
    <Sheet open title="Is the change live?" onClose={onClose} onSubmit={() => void start()} footer={<><Button onClick={onClose}>Not yet</Button><Button kind="primary" type="submit" icon="play" disabled={busy || !data}>{busy ? "Starting…" : "Yes, measure it"}</Button></>}>
      <div className="flex flex-col gap-3">
        <p>{data ? plural(data.visitors, "visitor") : "Visitors"} from the test that found the problem go to {m.host} again and look whether it’s still there.</p>
        {failed ? <Notice text={failed.message} /> : data ? <p className="text-fg-2">It uses about {cents(Math.min(data.cost, data.limit))} of credit, and at most {money(data.limit * DOLLAR)}.</p> : <Waiting text="Working out the cost" />}
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}
function Edit({ m, onClose }: { m: Move; onClose: () => void }) {
  const { team } = useApp(), { busy, error, act } = useAct(), [change, setChange] = useState(m.change), [after, setAfter] = useState(m.after);
  const save = () => act(async () => { await call("growth.decide", { team, id: m.id, to: "approved", change, after }); refresh("growth.list"); onClose(); });
  return (
    <Sheet open title="Change this idea" onClose={onClose} onSubmit={() => void save()} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !change.trim()}>Save and approve</Button></>}>
      <div className="flex flex-col gap-4"><TextArea label="What to change" rows={5} maxLength={4000} value={change} onChange={setChange} />{m.after && <TextArea label="New words" rows={3} maxLength={1000} value={after} onChange={setAfter} />}{error && <Notice text={error} />}</div>
    </Sheet>
  );
}

function One({ m }: { m: Move }) {
  const { team } = useApp(), { busy, error, act } = useAct(), [measures, setMeasures] = useState(false), [edits, setEdits] = useState(false), o = m.state === "done" ? outcome(m) : null;
  const decide = (to: "approved" | "dismissed" | "suggested") => void act(async () => { await call("growth.decide", { team, id: m.id, to }); refresh("growth.list", "growth.plan"); });
  return (
    <Pad className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5"><div className="flex flex-wrap items-center gap-2"><Tag text="Website" icon="globe" />{o && <Tag text={o.tag} icon={o.icon} tone={o.tone} />}<span className="text-meta text-fg-2">{m.host}</span></div><h3 className="text-section-title">{m.title}</h3><p>{m.why}</p></div>
      {o && <p className="text-fg-2">{o.text}</p>}
      <div className="flex flex-col gap-1"><p className="text-meta font-medium text-fg-2">What to change</p><p className="whitespace-pre-wrap">{m.change}</p></div>
      {m.after && <dl className="grid gap-x-4 gap-y-2 rounded-control bg-hover p-3 sm:grid-cols-[auto_1fr]">{m.before && <><dt className="text-fg-2">Now</dt><dd className="break-words">{m.before}</dd></>}<dt className="text-fg-2">Instead</dt><dd className="break-words font-medium">{m.after}</dd></dl>}
      <p className="text-fg-2">{m.expect} {m.of > 0 && `${m.hit} of ${plural(m.of, "visitor")} hit this problem. `}{m.run && <Link href={`/app/tests/${m.run}?tab=findings`} className="text-sage hover:underline">See the report</Link>}</p>
      {m.state === "measuring" && <div className="flex flex-wrap items-center gap-3"><div className="min-w-0 flex-1"><Waiting text={m.progress?.paused ? "The test is paused" : `Visitors are looking: ${m.progress?.done ?? 0} of ${m.progress?.of ?? 0} done`} /></div>{m.check && <ButtonLink size="small" href={`/app/tests/${m.check}`}>Open the test</ButtonLink>}</div>}
      {m.broke && <Notice tone="amber" text="The last measurement didn’t finish, so nothing is known yet. Measure it again." />}
      {error && <Notice text={error} />}
      <div className="flex flex-wrap gap-2">
        {m.state === "suggested" && <><Button kind="primary" icon="check" disabled={busy} onClick={() => decide("approved")}>Approve</Button><Button disabled={busy} onClick={() => setEdits(true)}>Change it…</Button><Button disabled={busy} onClick={() => decide("dismissed")}>Not now</Button></>}
        {m.state === "approved" && <><Button kind="primary" icon="play" onClick={() => setMeasures(true)}>It’s live, measure it</Button><Copy text={ideaTask(m)} label="Copy as a task" /><Button disabled={busy} onClick={() => decide("dismissed")}>Not now</Button></>}
        {m.state === "dismissed" && <Button disabled={busy} onClick={() => decide("suggested")}>Bring it back</Button>}
        {o && m.check && <ButtonLink href={`/app/tests/${m.check}`}>See the measurement</ButtonLink>}
        {o && <span className="self-center text-meta text-fg-2">{day(m.changed)}</span>}
      </div>
      {measures && <Measure m={m} onClose={() => setMeasures(false)} />}
      {edits && <Edit m={m} onClose={() => setEdits(false)} />}
    </Pad>
  );
}

type Made = Extract<Move["kind"], "segment" | "email" | "automation">;
const KIND = { website: { tag: "Website", icon: "globe" }, segment: { tag: "Segment", icon: "filter" }, email: { tag: "Email", icon: "envelope" }, automation: { tag: "Automation", icon: "diagram-project" } } as const;
const PLACE: Record<Made, string> = { segment: "/app/segments", email: "/app/campaigns", automation: "/app/automations" };
/** What an email or automation did, next to the team's own campaigns from before. */
function results(n: NonNullable<Move["numbers"]>) {
  const before = n.before && (n.before.campaigns === 1 ? ` Your last campaign before it had ${n.before.clicked}%.` : ` Your last ${n.before.campaigns === 3 ? "three" : "two"} campaigns before it averaged ${n.before.clicked}%.`);
  return `${n.clicked}% clicked, of ${n.delivered.toLocaleString()} delivered.${before || " There is no earlier campaign to compare it with."}`;
}
/** An idea for a segment, an email or an automation. */
function Draft({ m }: { m: Move }) {
  const { team } = useApp(), router = useRouter(), { busy, error, act } = useAct(), [makes, setMakes] = useState(false), d = m.draft!, kind = d.kind, href = m.made && `${PLACE[kind]}/${m.made}`;
  const decide = (to: "dismissed" | "suggested") => void act(async () => { await call("growth.decide", { team, id: m.id, to }); refresh("growth.list"); });
  const make = () => void act(async () => {
    setMakes(true);
    try { const r = await call("growth.make", { team, id: m.id, zone: Intl.DateTimeFormat().resolvedOptions().timeZone }); refresh("growth.list", "segments.list", "campaigns.list", "automations.list", "home.get"); router.push(`${PLACE[r.kind]}/${r.id}`); } finally { setMakes(false); }
  });
  return (
    <Pad className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5"><div className="flex flex-wrap items-center gap-2"><Tag text={KIND[kind].tag} icon={KIND[kind].icon} />{m.state === "done" && kind === "segment" && <Tag text="Made" icon="circle-check" tone="green" />}{m.source && <span className="text-meta text-fg-2">From {lower(m.source)}</span>}</div><h3 className="text-section-title">{m.title}</h3><p>{m.why}</p></div>
      <div className="flex flex-col gap-1 rounded-control bg-hover p-3">
        {d.kind === "segment" ? <><p className="break-words font-medium">{d.name}</p><p><RuleWords value={d.filter as Parameters<typeof RuleWords>[0]["value"]} /></p><p className="text-fg-2">{d.exact ? "" : "At least "}{plural(d.people, "person", "people")} matched when this was suggested.</p></>
          : d.kind === "email" ? <><p className="text-fg-2">To {d.segmentName}</p><p className="break-words font-medium">{d.subject}</p>{d.lines.map((l, n) => <p key={n} className="whitespace-pre-wrap break-words">{l}</p>)}</>
          : <><p className="break-words font-medium">{d.name}</p><ol className="flex flex-wrap items-center gap-x-2 gap-y-1">{[d.when, ...d.steps].map((x, n) => <li key={n} className="flex items-center gap-2 break-words">{n > 0 && <Icon name="arrow-right" size={11} className="shrink-0 text-fg-3" />}{x}</li>)}</ol></>}
      </div>
      {m.expect && <p className="text-fg-2">{m.expect}</p>}
      {m.numbers && <div className="flex flex-col gap-1"><p className="font-medium">{results(m.numbers)}</p><p className="text-meta text-fg-2">{m.numbers.small ? "These are small groups, so the difference may be chance." : "Different people and different weeks, so this is a hint and not proof."}</p></div>}
      {m.state === "measuring" && <p className="text-fg-2">{kind === "email" ? "It is being sent. The clicks show here when it is done." : "It is on. The clicks show here after 30 delivered emails, or after two weeks."}</p>}
      {m.state === "approved" && !m.gone && <p className="text-fg-2">{kind === "email" ? "The draft is waiting for you. Nothing was sent." : "The draft is waiting for you. It isn’t on yet."}</p>}
      {m.gone && <Notice tone="amber" text="What was made from this was deleted. You can make it again." />}
      {makes && <Waiting now text={kind === "segment" ? "Making the segment" : "Making the draft"} />}
      {error && <Notice text={error} />}
      <div className="flex flex-wrap items-center gap-2">
        {(m.state === "suggested" || m.gone) && <><Button kind="primary" icon="check" disabled={busy} onClick={make}>{kind === "segment" ? "Make the segment" : "Make the draft"}</Button><Button disabled={busy} onClick={() => decide("dismissed")}>Not now</Button></>}
        {m.state === "suggested" && kind !== "segment" && <span className="text-meta text-fg-2">This makes a draft. Nothing is sent until it is reviewed.</span>}
        {m.state === "dismissed" && <Button disabled={busy} onClick={() => decide("suggested")}>Bring it back</Button>}
        {href && <ButtonLink href={href}>{kind === "segment" ? "Open the segment" : kind === "email" ? "Open the campaign" : "Open the automation"}</ButtonLink>}
        {m.state === "done" && <span className="text-meta text-fg-2">{day(m.changed)}</span>}
      </div>
    </Pad>
  );
}

/** Says the price, then asks the agent. Without a host it looks at everything. */
function Find({ host, again }: { host: string; again: boolean }) {
  const { team } = useApp(), { data, error: failed } = useData("growth.plan", { team, host, go: false }), { busy, error, act } = useAct();
  const find = () => act(async () => { await call("growth.plan", { team, host, go: true }); refresh("growth.list", "credits.balance"); });
  if (failed) return <Notice text={failed.message} />;
  return (
    <Card><Pad className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0 flex-1 basis-72">
        {busy ? <Waiting now text={host ? "Reading the report and earlier results. This takes up to a minute." : "Reading your numbers and earlier results. This takes up to a minute."} /> : !data ? <Waiting text={host ? "Looking at the open problems" : "Adding up your numbers"} />
          : data.cost === null ? <p className="text-fg-2">{host ? `No open problem on ${host} still needs an idea. Measure what you changed, or run a new test.` : "There is nothing new to go on. Test a website or bring in more people, then look again."}</p>
          : <><p className="font-medium">{again ? "Look for other ideas" : host ? "Find out what to change next" : "Find out what to do next"}</p><p className="text-meta text-fg-2">{host ? "Up to three changes, from your open problems and what you tried before." : "Up to three changes, from your tests, visits, forms, campaigns and deals."} It uses about {cents(data.cost)} of credit.{again && " Ideas you haven’t decided about are replaced."}</p></>}
        {error && <div className="pt-2"><Notice text={error} /></div>}
      </div>
      {data && data.cost !== null && <Button kind={again ? undefined : "primary"} icon="sparkles" disabled={busy} onClick={() => void find()}>{again ? "New ideas" : "Find ideas"}</Button>}
    </Pad></Card>
  );
}

const ALL = "";
export function Growth() {
  const { team } = useApp(), { data: problems, error } = useData("problems.list", { team }), { data: moves, error: failed } = useData("growth.list", { team }, 6000), [chosen, setChosen] = useState(ALL), [tab, setTab] = useState<"now" | "done" | "dismissed">("now"), all = useData("growth.plan", problems && moves && !problems.length && !moves.length ? { team, host: ALL, go: false } : null);
  const hosts = [...new Set([...(problems ?? []), ...(moves ?? [])].map((x) => x.host).filter(Boolean))].sort(), host = hosts.includes(chosen) ? chosen : ALL, nothing = problems && moves && !problems.length && !moves.length;
  const group = (m: Move) => (m.gone ? "now" : m.state === "done" || m.state === "dismissed" ? m.state : "now"), mine = (moves ?? []).filter((m) => host === ALL || m.host === host), shown = mine.filter((m) => group(m) === tab), count = (t: string) => { const n = mine.filter((m) => group(m) === t).length; return n ? ` (${n})` : ""; };
  const groups = tab === "now" ? ([["Being measured", "measuring"], ["Approved", "approved"], ["Suggested", "suggested"]] as const).map(([title, s]) => ({ title, list: shown.filter((m) => m.state === s) })) : [{ title: undefined, list: shown }], trouble = error ?? failed;
  return (
    <>
      <PageHeader title="Growth" subtitle="What to change next, and whether it worked" tabs={<Tabs tabs={[{ id: "now", title: `To do${count("now")}` }, { id: "done", title: `Measured${count("done")}` }, { id: "dismissed", title: `Set aside${count("dismissed")}` }]} value={tab} onChange={setTab} />}>
        {hosts.length > 0 && <Select label="About" value={host} options={[ALL, ...hosts]} title={(h) => h || "About: All"} onChange={setChosen} className="w-52" />}
      </PageHeader>
      <Scroll>
        {trouble ? <Notice text={trouble.message} /> : !problems || !moves || (nothing && !all.data && !all.error) ? <Waiting text="Loading your ideas" />
          : nothing && all.error ? <Notice text={all.error.message} />
          : nothing && all.data?.cost === null ? <Empty icon="star" title="Nothing to go on yet" text="Test a website or bring in your people, and climbOS can suggest what to do next."><ButtonLink kind="primary" href="/app/tests/new">New test</ButtonLink><ButtonLink href="/app/import">Import people</ButtonLink></Empty>
          : <div className="flex flex-col gap-6">
            {tab === "now" && <Find key={host} host={host} again={shown.some((m) => m.state === "suggested")} />}
            {groups.filter((g) => g.list.length).map((g) => <Card key={g.title ?? tab} title={g.title}>{g.list.map((m) => (m.draft ? <Draft key={m.id} m={m} /> : <One key={m.id} m={m} />))}</Card>)}
            {!shown.length && tab !== "now" && <Empty icon="circle-check" title={tab === "done" ? "Nothing measured yet" : "Nothing set aside"} text={tab === "done" ? "Act on an idea, and its result shows here." : "Ideas you don’t want now are kept here, and aren’t suggested again."} />}
            <p className="text-meta text-fg-2">Simulated visitors are good at finding problems. They don’t predict sales.</p>
          </div>}
      </Scroll>
    </>
  );
}
