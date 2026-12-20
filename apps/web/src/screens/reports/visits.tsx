"use client";
// What real people do on the team's websites, and which of them are known.
import Link from "next/link";
import { useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day, plural, when } from "@/lib/format";
import { Bars, Chart, Line, Stat } from "@/ui/chart";
import { Button, Confirm, Copy, Empty, Field, Icon, IconButton, Notice, PageHeader, Select, Sheet, Switch, textLink, Waiting } from "@/ui/kit";
import { usePeek } from "@/ui/peek";
import { Failed } from "@/ui/states";
import { toast } from "@/ui/toast";
import { useApp } from "../app";
import { RecordPeek } from "../crm/record-view";
import { count, DatesButton, dayName, Few, useDates, type Dates } from "./dates";

type Site = Answer<"traffic.sites">["sites"][number];
const again = () => refresh("traffic.sites", "traffic.summary", "traffic.days", "traffic.pages", "traffic.sources", "traffic.people");

export function VisitsPage() {
  const { team, role } = useApp(), d = useDates(), { data, error } = useData("traffic.sites", { team }, 60_000), [opens, setOpens] = useState(false), [adds, setAdds] = useState(false), sites = data?.sites ?? [], site = sites.find((s) => s.id === d.param("site")) ?? sites[0];
  return (
    <>
      <PageHeader title="Visits" subtitle="Real visits, from people who agreed to be counted">
        {site && <>{sites.length > 1 && <Select label="Website" value={site.id} options={sites.map((s) => s.id)} title={(id) => sites.find((s) => s.id === id)?.host ?? ""} onChange={(id) => d.set({ site: id, page: null })} />}<DatesButton d={d} /><Button icon="gear" onClick={() => setOpens(true)}>Set up</Button></>}
      </PageHeader>
      {error && !data ? <div className="p-gutter"><Failed text={error.message} onAgain={again} /></div> : !data ? <Waiting text="Adding up visits" /> : !site ? (
        role === "member" ? <Empty icon="chart-line" title="Nothing is counted yet" text="An admin can add a website here, and then this shows who visits it." /> : <div className="min-h-0 flex-1 overflow-y-auto"><div className="max-w-[640px] p-gutter"><Setup onAdded={(id) => d.set({ site: id })} /></div></div>
      ) : <One key={site.id} site={site} d={d} />}
      {site && <Sheet title={adds ? "Add a website" : `Set up ${site.host}`} width="max-w-[640px]" open={opens} onClose={() => { setOpens(false); setAdds(false); }} footer={<><span className="flex-1">{!adds && role !== "member" && sites.length < 20 && <Button icon="plus" onClick={() => setAdds(true)}>Add another website</Button>}</span><Button onClick={() => { setOpens(false); setAdds(false); }}>Close</Button></>}>
        {adds ? <Setup onAdded={(id) => { setAdds(false); d.set({ site: id }); }} /> : <div className="flex flex-col gap-5"><Setup site={site} />{role !== "member" && <Choices site={site} onGone={() => { setOpens(false); d.set({ site: null }); }} />}</div>}
      </Sheet>}
    </>
  );
}

function One({ site, d }: { site: Site; d: Dates }) {
  const { team } = useApp(), page = d.param("page") ?? undefined, at = { team, site: site.id, from: d.range.from, to: d.range.to }, { data: s, error } = useData("traffic.summary", { ...at, page }, 60_000), { data: days } = useData("traffic.days", { ...at, page }, 60_000), { data: pages } = useData("traffic.pages", { ...at, most: 50 }, 60_000), [by, setBy] = useState<"from" | "source" | "campaign" | "country" | "device">("source"), { data: from } = useData("traffic.sources", { ...at, page, by, most: 20 }, 60_000), { data: known } = useData("traffic.people", { ...at, page }, 60_000), { peek, open, close } = usePeek(), was = (n: number) => (d.compare ? n : undefined), look = useAct();
  if (error && !s) return <div className="p-gutter"><Failed text={error.message} onAgain={again} /></div>;
  if (!s) return <Waiting text="Adding up visits" />;
  return (
    <div className="flex min-h-0 flex-1">
      <div className="relative min-h-0 min-w-0 flex-1 overflow-y-auto"><div className="flex max-w-[1200px] flex-col gap-4 p-gutter">
        {page && <div className="flex items-center gap-1 self-start rounded-chip bg-hover py-0.5 pl-2.5 pr-1"><span>Only {page}</span><IconButton name="xmark" kind="ghost" title="Show every page" onClick={() => d.set({ page: null })} /></div>}
        {site.quiet && <Notice tone="amber" text={site.seen ? `The script hasn’t been seen on ${site.host} since ${day(site.seen)}.` : `The script hasn’t been seen on ${site.host} yet.`}><Button disabled={look.busy} onClick={() => void look.act(async () => { const r = await call("traffic.check", { team: team!, site: site.id }); toast({ text: r.message }); again(); })}>{look.busy ? "Looking…" : "Check again"}</Button></Notice>}
        {look.error && <Notice text={look.error} />}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Visits" value={count(s.visits.n)} now={s.visits.n} was={was(s.visits.before)} />
          {s.visitors ? <Stat label="Visitors" value={count(s.visitors.n)} now={s.visitors.n} was={was(s.visitors.before)} note="Counted once a day" /> : <Stat label="Page views" value={count(s.views.n)} now={s.views.n} was={was(s.views.before)} />}
          <Stat label="People you know" value={`${count(s.known.n)}${s.known.atLeast ? "+" : ""}`} now={s.known.n} was={was(s.known.before)} />
          <Stat label="Form answers" value={count(s.forms.n)} now={s.forms.n} was={was(s.forms.before)} />
        </div>
        {s.small && s.visits.n > 0 && <Few text="Fewer than 30 visits, so shares and changes can jump around." />}
        {!days ? <Waiting text="Adding up visits" /> : <Chart title="Visits each day" summary={`Visits each day: ${count(s.visits.n)} in these dates`} head={["Day", "Visits", "Page views"]} rows={days.days.map((x) => [dayName(x.day), x.visits, x.views])} empty={!s.visits.n && "No visits in these dates."}><Line labels={days.days.map((x) => dayName(x.day))} series={[{ id: "visits", label: "Visits", part: "website", values: days.days.map((x) => x.visits) }]} before={d.compare ? days.days.map((x) => x.before) : undefined} /></Chart>}
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {!pages ? <Waiting text="Adding up pages" /> : <Chart title="Pages people saw" summary={`${count(pages.total)} page views on ${plural(pages.pages.length, "page")}`} head={["Page", "Views", "Seconds on it", "Open problems"]} rows={pages.pages.map((x) => [x.page === "*" ? "Every other page" : x.page, x.views, x.seconds === null ? "" : Math.round(x.seconds), x.problems.length])} empty={!pages.pages.length && "No visits in these dates."}>
            <ul className="flex flex-col">{pages.pages.slice(0, 12).map((x) => { const most = pages.pages[0]?.views || 1, name = x.page === "*" ? "Every other page" : x.page; return (
              <li key={x.page} className="border-b border-line py-1 last:border-0"><button type="button" disabled={x.page === "*"} aria-pressed={page === x.page} onClick={() => d.set({ page: page === x.page ? null : x.page })} className="grid h-7 w-full grid-cols-[minmax(5rem,12rem)_minmax(3rem,1fr)_auto] items-center gap-3 rounded-tiny px-1 text-left enabled:hover:bg-hover"><span className="truncate" title={name}>{name}</span><span className="h-4"><span className="block h-full rounded-r-tiny bg-(--part-website)" style={{ width: `${Math.max(1, (x.views / most) * 100)}%` }} /></span><span className="tabular-nums">{count(x.views)}</span></button>
                {x.problems.length > 0 && <Link href={`/app/problems?site=${encodeURIComponent(site.host)}&page=${encodeURIComponent(x.page)}&only=${x.problems.slice(0, 40).map(encodeURIComponent).join("~")}`} className="ml-1 inline-flex items-center gap-1.5 rounded-tiny text-meta text-amber hover:underline"><Icon name="triangle-exclamation" size={11} />{plural(x.problems.length, "open problem")}</Link>}</li>); })}</ul>
          </Chart>}
          {!from ? <Waiting text="Adding up where they came from" /> : <Chart title="Where they came from" summary={`${count(from.total)} visits, by where they came from`} head={["From", "Visits"]} rows={from.rows.map((r) => [r.label, r.n])} empty={!from.rows.length && (by === "campaign" ? "No visits from a campaign in these dates." : by === "from" ? "Nobody came from another website in these dates." : by === "country" ? "The country isn’t known for these visits." : "No visits in these dates.")}
            action={<Select label="Show by" value={by} options={["source", "from", "campaign", "country", "device"] as const} title={(x) => ({ source: "Kind", from: "Website", campaign: "Campaign", country: "Country", device: "Device" })[x]} onChange={setBy} />}><Bars sorted bars={from.rows.map((r) => ({ id: r.value, label: r.label, value: r.n, part: "website" as const }))} /></Chart>}
        </div>
        <section className="flex flex-col gap-2"><h2 className="text-section-title">People you know who visited</h2>
          {!known ? <Waiting text="Matching visits with your people" /> : <>{known.stale && <Notice tone="amber" text={known.stale} />}{!known.people.length ? <p className="rounded-card border border-line-2 py-8 text-center text-fg-2">Nobody you know in these dates. People are recognised when they click a campaign or fill in a form.</p> : (
            <div className="overflow-x-auto rounded-card border border-line-2"><table className="w-full"><thead className="text-left text-meta text-fg-2"><tr className="border-b border-line-2"><th className="py-2 pl-4 font-medium">Person</th><th className="font-medium max-sm:hidden">Company</th><th className="pr-4 text-right font-medium">Visits</th><th className="pr-6 text-right font-medium max-sm:hidden">Pages</th><th className="whitespace-nowrap pr-4 font-medium">Last visit</th></tr></thead>
              <tbody>{known.people.map((x) => <tr key={x.person} className="h-11 border-b border-line last:border-0 hover:bg-hover"><td className="max-w-60 py-1 pl-4 pr-3"><button type="button" onClick={() => open("person", x.person)} className="block max-w-full truncate rounded-tiny text-left font-medium hover:underline">{x.name || x.email || "Someone"}</button></td><td className="max-w-52 truncate pr-3 text-fg-2 max-sm:hidden">{x.company}</td><td className="pr-4 text-right tabular-nums">{count(x.visits)}</td><td className="pr-6 text-right tabular-nums max-sm:hidden">{count(x.views)}</td><td className="whitespace-nowrap pr-4 text-fg-2">{when(x.last)}</td></tr>)}</tbody></table></div>)}
            {known.total > known.people.length && <p className="text-meta text-fg-2">The newest {known.people.length} of {count(known.total)}.</p>}</>}
        </section>
      </div></div>
      {peek?.kind === "person" && <RecordPeek kind="person" id={peek.id} onClose={close} />}
    </div>
  );
}

const Step = ({ n, title, done, children }: { n: number; title: string; done?: boolean; children: React.ReactNode }) => <li className="flex gap-3"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-hover text-meta tabular-nums">{done ? <Icon name="check" size={11} className="text-sage" label="Done" /> : n}</span><div className="flex min-w-0 flex-1 flex-col gap-2 pb-5"><h3 className="font-medium leading-6">{title}</h3>{children}</div></li>;
function Setup({ site, onAdded }: { site?: Site; onAdded?: (id: string) => void }) {
  const { team, role } = useApp(), [url, setUrl] = useState(""), add = useAct(), look = useAct(), [found, setFound] = useState<{ found: boolean; message: string } | null>(null);
  const adds = () => void add.act(async () => { const s = await call("traffic.addSite", { team: team!, url, zone: Intl.DateTimeFormat().resolvedOptions().timeZone }); refresh("traffic.sites"); onAdded?.(s.id); });
  return (
    <ol className="flex flex-col">
      <Step n={1} title="Which website?" done={Boolean(site)}>{site ? <p className="text-fg-2">{site.host}</p> : <div className="flex items-start gap-2"><div className="flex-1"><Field label="Website address" placeholder="acme.com" value={url} onChange={setUrl} error={add.error || undefined} maxLength={200} autoCapitalize="none" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (url.trim()) adds(); } }} /></div><Button kind="primary" onClick={adds} disabled={add.busy || !url.trim()}>{add.busy ? "Adding…" : "Add"}</Button></div>}</Step>
      <Step n={2} title="Put this on every page">{site ? <><pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-control border border-line-2 bg-hover p-3 font-mono text-meta">{site.script}</pre><div className="flex items-center gap-2"><Copy text={site.script} /><span className="text-fg-2">It goes just before the end of the page’s head.</span></div></> : <p className="text-fg-2">The line to add shows here once the website is added.</p>}</Step>
      <Step n={3} title="Check that it works" done={Boolean(site?.seen || site?.looked?.found)}>{site && <>{role !== undefined && <Button className="self-start" disabled={look.busy} onClick={() => void look.act(async () => { setFound(null); setFound(await call("traffic.check", { team: team!, site: site.id })); refresh("traffic.sites"); })}>Check now</Button>}{look.busy && <Waiting now className="!p-0" text={`Looking for the script on ${site.host}`} />}{look.error && <Notice text={look.error} />}{found && <Notice tone={found.found ? "sage" : "amber"} text={found.message} />}{!found && site.seen && <p className="text-fg-2">Last seen {when(site.seen)}.</p>}</>}</Step>
      <li className="text-fg-2">The script counts nothing until a visitor agrees.</li>
    </ol>
  );
}
function Choices({ site, onGone }: { site: Site; onGone: () => void }) {
  const { team } = useApp(), { busy, error, act } = useAct(), [w, setW] = useState(site.words), [gone, setGone] = useState(false), change = (c: object) => void act(async () => { await call("traffic.setSite", { team: team!, site: site.id, ...c }); refresh("traffic.sites"); }), same = JSON.stringify(w) === JSON.stringify(site.words);
  return (
    <section className="flex flex-col gap-4 border-t border-line-2 pt-5"><h3 className="text-section-title">What visitors see</h3>
      <div className="flex items-center justify-between gap-4"><div><p>Your website already asks</p><p className="text-meta text-fg-2">The script then waits for your own banner to say yes.</p></div><Switch label="Your website already asks" on={site.own} disabled={busy} onChange={(own) => change({ own })} /></div>
      {!site.own && <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1"><span className="text-meta text-fg-2">The question</span><Field label="The question" value={w.question} onChange={(question) => setW({ ...w, question })} maxLength={300} /></label>
        <div className="grid grid-cols-2 gap-3"><label className="flex flex-col gap-1"><span className="text-meta text-fg-2">Yes button</span><Field label="Yes button" value={w.yes} onChange={(yes) => setW({ ...w, yes })} maxLength={40} /></label><label className="flex flex-col gap-1"><span className="text-meta text-fg-2">No button</span><Field label="No button" value={w.no} onChange={(no) => setW({ ...w, no })} maxLength={40} /></label></div>
        <label className="flex flex-col gap-1"><span className="text-meta text-fg-2">Link to your privacy page</span><Field label="Link to your privacy page" placeholder={`https://${site.host}/privacy`} value={w.link ?? ""} onChange={(link) => setW({ ...w, link })} maxLength={300} /></label>
        <div className="flex items-center gap-2"><Button onClick={() => change({ words: { ...w, link: w.link?.trim() || undefined } })} disabled={busy || same}>{busy ? "Saving…" : "Save the words"}</Button>{same && <span className="text-meta text-fg-2">Saved</span>}</div></div>}
      {error && <Notice text={error} />}
      <button type="button" className={`${textLink} self-start !text-red`} onClick={() => setGone(true)}>Stop counting this website…</button>
      <Confirm open={gone} title={`Stop counting ${site.host}?`} text="Every visit counted on it is deleted for good. This can’t be undone. Take the script off your pages as well." actions={[{ title: "Stop and delete the visits", danger: true, onClick: () => void act(async () => { await call("traffic.removeSite", { team: team!, site: site.id }); again(); onGone(); toast({ text: `${site.host} isn’t counted any more.` }); }) }]} onClose={() => setGone(false)} />
    </section>
  );
}
