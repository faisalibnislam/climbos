"use client";
// Everyone who went through an automation, and each step taken for them.
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useDeferredValue, useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { when } from "@/lib/format";
import { Stat } from "@/ui/chart";
import { Button, ButtonLink, Confirm, cx, Empty, Icon, Notice, PageHeader, Scroll, Search, Segmented, Tabs, Tag, Waiting } from "@/ui/kit";
import { Peek } from "@/ui/peek";
import { Failed } from "@/ui/states";
import { toast } from "@/ui/toast";
import { useApp } from "../app";
import { ago, LOOK, type Auto } from "./choices";
import { wayTitle, stepOf } from "./edit";

type Run = Answer<"automations.runs">["items"][number];
const FILTERS = [{ id: "all", title: "All" }, { id: "active", title: "Inside" }, { id: "finished", title: "Finished" }, { id: "stopped", title: "Stopped" }, { id: "failed", title: "Didn’t finish" }] as const;
const who = (r: Pick<Run, "person" | "company" | "deal" | "name">) => r.name || "Someone";
const State = ({ run: r }: { run: Pick<Run, "state" | "until" | "why"> }) => r.state === "finished" ? <Tag tone="green" text="Finished" /> : r.state === "failed" ? <Tag tone="red" text="Didn’t finish" /> : r.state === "stopped" ? <Tag text={r.why ? `Stopped: ${r.why}` : "Stopped"} /> : r.state === "held" ? <Tag text="Held while paused" /> : <Tag tone="blue" text={r.until ? `Waiting until ${ago(r.until)}` : "Working"} />;
const openHref = (r: Pick<Run, "person" | "company" | "deal">) => (r.person ? `/app/people/${r.person}` : r.deal ? `/app/deals/${r.deal}` : r.company ? `/app/companies/${r.company}` : null);

export function RunsPage({ data: a }: { data: Auto }) {
  const { team } = useApp(), router = useRouter(), search = useSearchParams(), open = search.get("run"), [state, setState] = useState<(typeof FILTERS)[number]["id"]>("all"), [text, setText] = useState(""), find = useDeferredValue(text.trim()), [older, setOlder] = useState<{ of: string; items: Run[]; more: boolean } | null>(null), { busy, error: failed, act } = useAct(), base = `/app/automations/${a.id}`;
  const { data: n } = useData("automations.counts", { team, automation: a.id }, 15_000), { data, error } = useData("automations.runs", { team, automation: a.id, state: state === "all" ? undefined : state, find: find || undefined }, 15_000), of = `${state} ${find}`, rest = older?.of === of ? older : null, newest = data?.items ?? [], items = [...newest, ...(rest?.items.filter((r) => !newest.some((x) => x.id === r.id)) ?? [])], more = rest ? rest.more : Boolean(data?.more), at = items.findIndex((r) => r.id === open);
  const load = () => void act(async () => { const p = await call("automations.runs", { team, automation: a.id, state: state === "all" ? undefined : state, find: find || undefined, before: items.at(-1)!.at }); setOlder({ of, items: [...(rest?.items ?? []), ...p.items], more: p.more }); });
  const show = (id: string | null) => router.replace(id ? `${base}?tab=runs&run=${id}` : `${base}?tab=runs`, { scroll: false }), head = "h-9 px-3 text-left text-meta font-medium text-fg-2", say = (x: number | undefined) => (x === undefined ? "…" : x.toLocaleString());
  return (
    <>
      <PageHeader title={a.name} back={{ href: "/app/automations", title: "Automations" }} tabs={<Tabs value="runs" tabs={[{ id: "build", title: "Build", href: base }, { id: "runs", title: "Runs", href: `${base}?tab=runs` }]} />} />
      <Scroll width="max-w-[1200px]"><div className="flex flex-col gap-4">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-3"><Stat label="Inside now" value={say(n?.inside)} /><Stat label="Finished" note="Last 30 days" value={say(n?.finished)} /><Stat label="Stopped" note="Last 30 days" value={say(n?.stopped)} /><Stat label="Didn’t finish" note="Last 30 days" value={say(n?.failed)} /><Stat label="Emails sent" note="Last 30 days" value={say(n?.emails)} /></div>
        {error ? <Failed text={error.message} onAgain={() => refresh("automations.runs")} /> : data && !items.length && state === "all" && !find ? <Empty icon="diagram-project" title="No runs yet" text="Once it is on, everyone who enters shows here with each step taken.">{a.state !== "on" && <ButtonLink kind="primary" href={base}>Back to the steps</ButtonLink>}</Empty> : <>
          <div className="flex flex-wrap items-center gap-2"><Search value={text} onChange={setText} placeholder="Find a person" className="w-60 max-sm:w-full" /><div className="max-w-full overflow-x-auto"><Segmented label="Which runs" value={state} options={FILTERS} onChange={setState} /></div></div>
          {!data ? <Waiting text="Loading runs" /> : !items.length ? <p className="py-6 text-fg-2">{find ? "Nobody by that name here." : "Nobody here now."}</p> : <>
            <table className="w-full table-fixed border-collapse max-sm:hidden"><thead><tr className="border-b border-line-2"><th className={head}>Who</th><th className={`${head} w-32`}>Entered</th><th className={head}>Where</th><th className={`${head} w-72`}>State</th></tr></thead>
              <tbody>{items.map((r) => <tr key={r.id} onClick={() => show(r.id)} className={cx("h-11 cursor-pointer border-b border-line hover:bg-hover", r.id === open && "bg-press")}><td className="px-3"><button type="button" onClick={(e) => { e.stopPropagation(); show(r.id); }} className="block max-w-full truncate rounded-tiny font-medium hover:underline">{who(r)}</button></td><td className="px-3 text-fg-2">{when(r.at)}</td><td className="truncate px-3 text-fg-2">{r.now ? `${r.now.n}. ${r.now.words}` : "Done"}</td><td className="truncate px-3"><State run={r} /></td></tr>)}</tbody></table>
            <ul className="sm:hidden">{items.map((r) => <li key={r.id} className="border-b border-line"><button type="button" onClick={() => show(r.id)} className="flex w-full flex-col items-start gap-1 py-3 text-left"><span className="font-medium">{who(r)}</span>{r.now && <span className="text-meta text-fg-2">{r.now.n}. {r.now.words}</span>}<State run={r} /></button></li>)}</ul>
            {failed && <Notice text={failed} />}{more && <Button className="self-start" disabled={busy} onClick={load}>{busy ? "Loading…" : "Show older"}</Button>}</>}
        </>}</div></Scroll>
      <Peek open={Boolean(open)} title="One run" onClose={() => show(null)} place={at >= 0 ? `${at + 1} of ${items.length}${more ? "+" : ""}` : undefined} onPrev={at > 0 ? () => show(items[at - 1]!.id) : undefined} onNext={at >= 0 && at < items.length - 1 ? () => show(items[at + 1]!.id) : undefined}>{open && <OneRun key={open} id={open} auto={a} />}</Peek>
    </>
  );
}
function OneRun({ id, auto }: { id: string; auto: Auto }) {
  const { team, role } = useApp(), { data: r, error } = useData("automations.run", { team, id }, 10_000), [out, setOut] = useState(false), { busy, error: failed, act } = useAct(), again = () => refresh("automations.run", "automations.runs", "automations.counts", "automations.get");
  if (error) return <div className="p-4"><Failed text={error.message} onAgain={() => refresh("automations.run")} /></div>;
  if (!r) return <Waiting text="Loading this run" />;
  const href = openHref(r), name = who(r), inside = r.state === "active" || r.state === "held";
  return (
    <div className="flex flex-col gap-4 p-4">
      <div><h2 className="text-section-title">{name}</h2><p className="text-fg-2">{r.cause ? `${r.cause}, ` : "Entered "}{ago(r.at)}</p></div><div><State run={r} /></div>
      {failed && <Notice text={failed} />}
      {r.state === "failed" && r.why && <Notice text={r.why} />}
      <div className="flex flex-wrap gap-2">{href && <ButtonLink size="small" href={href}>{r.person ? "Open person" : r.deal ? "Open deal" : "Open company"}</ButtonLink>}
        {r.state === "failed" && role !== "member" && <><Button size="small" disabled={busy || auto.state !== "on"} onClick={() => void act(async () => { await call("automations.retry", { team, id }); again(); toast({ text: "Trying that step again." }); })}>Try this step again</Button><Button size="small" kind="ghost" disabled={busy || auto.state !== "on"} onClick={() => void act(async () => { await call("automations.retry", { team, id, skip: true }); again(); toast({ text: "Skipped it. The next step is up." }); })}>Skip this step</Button></>}
        {inside && <Button size="small" onClick={() => setOut(true)}>Take out</Button>}</div>
      {r.state === "failed" && <p className="text-meta text-fg-2">{role === "member" ? "An admin can try the step again." : auto.state !== "on" ? "Turn the automation on to try it again." : ""}</p>}
      <ol className="flex flex-col">{r.steps.map((s, n) => { const g = stepOf(auto.graph, s.id), fork = g && s.way && s.way !== "next" ? g.kind === "check" ? wayTitle(g, s.way === "yes" ? 0 : 1) : s.way === "late" ? "Time ran out" : null : null; return (
        <li key={n} className="flex gap-3 border-l border-line-2 pb-4 pl-4 last:pb-0"><span className={cx("-ml-[25px] mt-0.5 grid size-4 shrink-0 place-items-center rounded-full", s.state === "failed" ? "bg-red text-white" : s.state === "skipped" ? "bg-amber-soft text-amber" : s.state === "working" ? "bg-blue-soft text-blue" : "bg-press text-fg-2")}><Icon name={s.state === "failed" ? "xmark" : s.state === "skipped" ? "arrow-turn-down-right" : s.state === "working" ? "clock" : "check"} size={8} label={s.state === "failed" ? "Didn’t work" : s.state === "skipped" ? "Skipped" : s.state === "working" ? "Working" : "Done"} /></span>
          <div className="min-w-0 flex-1"><p className="break-words">{s.kind in LOOK && <Icon name={LOOK[s.kind as keyof typeof LOOK].icon} size={11} className="mr-1.5 inline-block align-[-1px] text-fg-2" />}{s.n}. {s.words}{fork && <span className="text-fg-2">: {fork}</span>}</p>{s.what && <p className={cx("break-words text-meta", s.state === "failed" ? "text-red" : s.state === "skipped" ? "text-amber" : "text-fg-2")}>{s.what}</p>}
            <p className="text-meta text-fg-3">{s.state === "working" && s.until ? `Until ${ago(s.until)}` : ago(s.endedAt ?? s.at)}{s.tries > 1 ? `, tried ${s.tries} times` : ""}{s.test && <>, <Link href={`/app/tests/${s.test}`} className="text-sage hover:underline">see the test</Link></>}</p></div></li>); })}{!r.steps.length && <li className="text-fg-2">No step taken yet.</li>}</ol>
      <Confirm open={out} title={`Take ${name} out?`} text="Nothing more happens to this person from this automation." onClose={() => setOut(false)} actions={[{ title: "Take out", danger: true, onClick: () => void act(async () => { await call("automations.eject", { team, id }); again(); toast({ text: `Took ${name} out.` }); }) }]} />
    </div>
  );
}
