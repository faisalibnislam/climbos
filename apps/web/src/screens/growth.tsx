"use client";
// The growth agent: what to change next, followed until a test has looked whether it worked.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ideaTask } from "@climbos/engine";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day, DOLLAR, money, plural } from "@/lib/format";
import { Button, ButtonLink, Card, Copy, Empty, Notice, Pad, PageHeader, Scroll, Select, Sheet, Tabs, Tag, TextArea, Waiting } from "@/ui/kit";
import { useApp } from "./app";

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
      <div className="flex flex-col gap-1.5">{o && <div className="flex"><Tag text={o.tag} icon={o.icon} tone={o.tone} /></div>}<h3 className="text-section-title">{m.title}</h3><p>{m.why}</p></div>
      {o && <p className="text-fg-2">{o.text}</p>}
      <div className="flex flex-col gap-1"><p className="text-meta font-medium text-fg-2">What to change</p><p className="whitespace-pre-wrap">{m.change}</p></div>
      {m.after && <dl className="grid gap-x-4 gap-y-2 rounded-control bg-hover p-3 sm:grid-cols-[auto_1fr]">{m.before && <><dt className="text-fg-2">Now</dt><dd className="break-words">{m.before}</dd></>}<dt className="text-fg-2">Instead</dt><dd className="break-words font-medium">{m.after}</dd></dl>}
      <p className="text-fg-2">{m.expect} {m.of > 0 && `${m.hit} of ${plural(m.of, "visitor")} hit this problem. `}<Link href={`/app/tests/${m.run}?tab=findings`} className="text-sage hover:underline">See the report</Link></p>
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

/** Says the price, then asks the agent. */
function Find({ host, again }: { host: string; again: boolean }) {
  const { team } = useApp(), { data, error: failed } = useData("growth.plan", { team, host, go: false }), { busy, error, act } = useAct();
  const find = () => act(async () => { await call("growth.plan", { team, host, go: true }); refresh("growth.list", "credits.balance"); });
  if (failed) return <Notice text={failed.message} />;
  return (
    <Card><Pad className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0 flex-1 basis-72">
        {busy ? <Waiting now text="Reading the report and earlier results. This takes up to a minute." /> : !data ? <Waiting text="Looking at the open problems" />
          : data.cost === null ? <p className="text-fg-2">No open problem on {host} still needs an idea. Measure what you changed, or run a new test.</p>
          : <><p className="font-medium">{again ? "Look for other ideas" : "Find out what to change next"}</p><p className="text-meta text-fg-2">Up to three changes, from your open problems and what you tried before. It uses about {cents(data.cost)} of credit.</p></>}
        {error && <div className="pt-2"><Notice text={error} /></div>}
      </div>
      {data && data.cost !== null && <Button kind={again ? undefined : "primary"} icon="sparkles" disabled={busy} onClick={() => void find()}>{again ? "New ideas" : "Find ideas"}</Button>}
    </Pad></Card>
  );
}

export function Growth() {
  const { team } = useApp(), { data: problems, error } = useData("problems.list", { team }), { data: moves, error: failed } = useData("growth.list", { team }, 6000), [chosen, setChosen] = useState(""), [tab, setTab] = useState<"now" | "done" | "dismissed">("now");
  const hosts = [...new Set([...(problems ?? []), ...(moves ?? [])].map((x) => x.host))].sort(), newest = [...(problems ?? [])].sort((a, b) => b.last - a.last)[0]?.host, host = hosts.includes(chosen) ? chosen : (newest ?? hosts[0] ?? "");
  const group = (m: Move) => (m.state === "done" || m.state === "dismissed" ? m.state : "now"), mine = (moves ?? []).filter((m) => m.host === host), shown = mine.filter((m) => group(m) === tab), count = (t: string) => { const n = mine.filter((m) => group(m) === t).length; return n ? ` (${n})` : ""; };
  const groups = tab === "now" ? ([["Being measured", "measuring"], ["Approved", "approved"], ["Suggested", "suggested"]] as const).map(([title, s]) => ({ title, list: shown.filter((m) => m.state === s) })) : [{ title: undefined, list: shown }], trouble = error ?? failed;
  return (
    <>
      <PageHeader title="Growth" subtitle="What to change next on your website, and whether it worked" tabs={<Tabs tabs={[{ id: "now", title: `To do${count("now")}` }, { id: "done", title: `Measured${count("done")}` }, { id: "dismissed", title: `Set aside${count("dismissed")}` }]} value={tab} onChange={setTab} />}>
        {hosts.length > 1 && <Select label="Website" value={host} options={hosts} title={(h) => h} onChange={setChosen} className="w-52" />}
      </PageHeader>
      <Scroll>
        {trouble ? <Notice text={trouble.message} /> : !problems || !moves ? <Waiting text="Loading your ideas" />
          : !host ? <Empty icon="star" title="Test your website first" text="The growth agent works from what visitors struggled with. Run a full test, and it can suggest what to change."><ButtonLink kind="primary" href="/app/tests/new">New test</ButtonLink></Empty>
          : <div className="flex flex-col gap-6">
            {tab === "now" && <Find key={host} host={host} again={shown.some((m) => m.state === "suggested")} />}
            {groups.filter((g) => g.list.length).map((g) => <Card key={g.title ?? tab} title={g.title}>{g.list.map((m) => <One key={m.id} m={m} />)}</Card>)}
            {!shown.length && tab !== "now" && <Empty icon="circle-check" title={tab === "done" ? "Nothing measured yet" : "Nothing set aside"} text={tab === "done" ? "Approve an idea, make the change, then measure it." : "Ideas you don’t want now are kept here, and aren’t suggested again."} />}
            <p className="text-meta text-fg-2">Simulated visitors are good at finding problems. They don’t predict sales.</p>
          </div>}
      </Scroll>
    </>
  );
}
