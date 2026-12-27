"use client";
// Two tests with the same visitors, side by side. An ad and its landing page are one journey instead, and a whole campaign is one with its emails.
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { everyVisit, faceUrl, figureCss, colorsOn, KINDS, versusCss, versusFigures, versusManyCss, versusManyFigures, type Relation, type Run, type SubjectType, type VersusOptions, type Visit } from "@climbos/engine";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { underPage } from "@/lib/headings";
import { download } from "@/lib/download";
import { plural, used, when } from "@/lib/format";
import { isOver as over } from "@/lib/journey";
import { namesOfSides } from "@/lib/side-names";
import { Button, ButtonLink, Confirm, Empty, IconButton, Menu, Meter, Notice, PageHeader, Scroll, Tip, Waiting } from "@/ui/kit";
import { manages, useApp } from "./app";
import { CampaignCard } from "./campaign-card";
import { JourneyCard, type JourneyPart } from "./journey-card";
import { called, filedAs } from "@/lib/called";

type Side = Answer<"runs.list">[number];
const look = colorsOn(".rf") + figureCss + versusCss + versusManyCss;
/** An email test, read in an inbox: its versions are its original subject line and the options tested beside it. */
const inInbox = (s: Pick<Side, "subject">) => Boolean(s.subject && KINDS[s.subject as SubjectType]?.inbox);
/** A search ad test: its versions are its original headlines and the options tested beside them. */
const onResults = (s: Pick<Side, "subject">) => Boolean(s.subject && KINDS[s.subject as SubjectType]?.serp);
/** A test met in a scene of its own, such as a feed or an article, or part by part, such as a story, and what its people are called. */
const sceneOf = (s: Pick<Side, "subject">) => { const kind = s.subject ? KINDS[s.subject as SubjectType] : undefined; return kind?.scene || kind?.reads ? kind : undefined; };
export const pairName = (a: Pick<Side, "host" | "relation" | "subject"> & { project?: string | null }, b?: Pick<Side, "host"> & { project?: string | null }, sides = 2) => (a.relation === "campaign" ? `${called(a)}, whole campaign` : a.relation === "adToPage" ? `${called(a)}, ad to page` : a.relation === "versions" ? (inInbox(a) ? `${called(a)}, subject lines` : onResults(a) ? `${called(a)}, headlines` : sceneOf(a) ? `${called(a)}, versions` : `${called(a)}, two versions`) : sides > 2 ? `${called(a)} and ${sides - 1} competitors` : `${called(a)} and ${b ? called(b) : "a competitor"}`);
/** What side `n` is called, the way the comparison names it. */
export const sideName = (s: Pick<Side, "host" | "relation" | "subject"> & { project?: string | null }, n: number) => (s.relation === "campaign" ? (["The ad", "The landing page", "The emails"][n] ?? called(s)) : s.relation === "adToPage" ? (n ? "The landing page" : "The ad") : s.relation !== "versions" ? called(s) : inInbox(s) || onResults(s) ? (n ? `Option ${"AB"[n - 1]}` : "Original") : `Version ${"ABC"[n] ?? n + 1}`);
/** Whether the tests of a pair follow each other instead of being compared: an ad and its page, or a whole campaign. */
const follows = (s?: Pick<Side, "relation">) => s?.relation === "adToPage" || s?.relation === "campaign";
/** The browser tab of an ad and its landing page, or of a campaign. Null for a comparison, whose tab says so. */
export const tabTitle = (first?: Pick<Side, "host" | "relation" | "subject"> & { project?: string | null }) => (first && follows(first) ? `${pairName(first)} · climbOS` : null);
/** Names the browser tab, and gives back its earlier title when called, unless the next page has named it by then. */
export function nameTab(title: string): () => void {
  const before = document.title;
  document.title = title;
  return () => { if (document.title === title) document.title = before; };
}
/** The comparison's figures: an email's start with what its readers did in the inbox, a search ad's with what its searchers did on the results page, and a social ad's or a post's with what its viewers did in the feed. */
export const pairHtml = (runs: Run[], relation: Relation | null, o: VersusOptions = {}) => (runs.length > 2 ? versusManyFigures(runs, (f) => faceUrl(f), relation ?? "competitor", o) : runs.length === 2 && relation ? versusFigures(runs[0]!, runs[1]!, relation, (f) => faceUrl(f), o) : "");

/** One side while the comparison waits: its name, an email's subject line (whole in a tooltip when cut off), how far it got and what it used. */
export function SideProgress({ s, n, mail }: { s: Side; n: number; mail: boolean }) {
  const name = sideName(s, n), one = mail ? "reader" : onResults(s) ? "searcher" : (sceneOf(s)?.reader ?? "visitor");
  return (
    <section className="flex flex-col gap-3 rounded-card border border-line-2 p-4">
      <div><h2 className="text-section-title">{name}</h2>{mail && s.title && <Tip text={s.title}><p className="truncate font-medium">{s.title}</p></Tip>}<p className="text-fg-2">{{ queued: "Waiting to start", running: s.done ? `${s.done} of ${plural(s.visitors, one)} done` : "Getting ready", paused: "Paused. Open it to continue.", finished: "The report is ready", failed: "It didn’t finish", interrupted: "It was stopped" }[s.status]}</p></div>
      <Meter value={s.status === "finished" ? s.visitors : s.done} total={s.visitors} label={`Progress of ${name}`} /><p className="text-meta tabular-nums text-fg-2">{used(s.charged)} used</p>
    </section>
  );
}

export function Pair({ id }: { id: string }) {
  const { team, role } = useApp(), router = useRouter(), [done, setDone] = useState(false), { data: list, error: lost } = useData("runs.list", { team, limit: 200 }, done ? undefined : 4000);
  const sides = useMemo(() => (list ?? []).filter((r) => r.pair === id).sort((a, b) => a.side - b.side), [list, id]), trip = follows(sides[0]);
  // A journey is counted from the moment its ad test is over, and followed until every test is.
  const ready = sides.length >= 2 ? (trip ? over(sides[0]!) : sides.every((s) => s.status === "finished")) : list !== undefined, settled = trip ? sides.every(over) : ready;
  // An old comparison isn't in the list any more, so it is asked for directly.
  const { data, error } = useData("runs.pair", ready ? { team, pair: id } : null), { busy, error: failed, act } = useAct(), [deletes, setDeletes] = useState(false), [doing, setDoing] = useState("");
  useEffect(() => setDone(settled), [settled]);
  // What was read before a side ended lacks its report.
  const stand = trip ? sides.map((s) => `${s.uuid} ${s.status}`).join() : "", stood = useRef("");
  useEffect(() => { if (stood.current && stand && stood.current !== stand) refresh("runs.pair"); stood.current = stand; }, [stand]);
  const runs = useMemo(() => data?.map((d) => { const run = JSON.parse(d.body) as Run; return { ...run, visits: everyVisit(run.setup, d.visits.map((v) => JSON.parse(v.body) as Visit)) }; }), [data]);
  const html = useMemo(() => (runs && !follows(data![0]) ? pairHtml(runs, data![0]!.relation as Relation | null, { counted: data!.every((d) => d.counted !== false), ...(data![0]!.relation === "versions" ? { names: [...namesOfSides(data!).values()] } : {}) }) : ""), [runs, data]);
  // Named once it is read.
  const tab = tabTitle(data?.[0] ?? sides[0]);
  useEffect(() => (tab ? nameTab(tab) : undefined), [tab]);
  const trouble = error ?? lost, missing = trouble?.code === "not_found";
  if (trouble) return <Empty fill icon="circle-exclamation" title={missing ? "This comparison isn’t here" : "This comparison can’t be opened"} text={missing ? "It was deleted, or it belongs to another team." : trouble.message}><ButtonLink href="/app/new">New test</ButtonLink></Empty>;
  const first = data?.[0] ?? sides[0], second = data?.[1] ?? sides[1], all = data ?? sides;
  if (!first) return <div className="p-gutter"><Waiting text="Opening the comparison" /></div>;
  const save = (format: "pdf" | "html") => { setDoing("Preparing the file"); return act(() => download(`/api/export/${id}?pair=1&team=${team}&format=${format}`, `${first.relation === "campaign" ? `${called(first)} whole campaign` : first.relation === "adToPage" ? `${called(first)} ad to page` : `${filedAs(first, first.subject ? { type: first.subject, title: first.title } : null)} comparison`}.${format}`)); }, name = sideName, mail = inInbox(first);
  const isCampaign = first.relation === "campaign", isTrip = follows(first), part = (n: number): JourneyPart | null => {
    const at = data?.findIndex((d) => d.side === n) ?? -1, read = data?.[at], info = sides.find((s) => s.side === n) ?? read;
    // A run read before its test ended waits for the newer one.
    return info ? { info, run: read && read.status === info.status ? runs![at]! : null } : null;
  };
  const ad = isTrip ? part(0) : null, page = isTrip ? part(1) : null, emails = isCampaign ? part(2) : null, whole = isTrip ? (!isCampaign || Boolean(emails && over(emails.info))) && Boolean(ad?.info.status === "finished" && page && over(page.info)) : Boolean(html);
  const stuck = sides.length >= 2 && sides.every(over) && !ready;
  return (
    <>
      <PageHeader width="max-w-[1080px]" project={first.host} title={pairName(first, second, all.length)} subtitle={isCampaign ? `Whoever clicks the ad sees the page, and whoever signs up there gets the emails · ${when(first.date)}` : isTrip ? `Whoever clicks the ad goes on to the page it opens · ${when(first.date)}` : `The same ${mail ? "readers" : onResults(first) ? "searchers" : (sceneOf(first)?.readers ?? "visitors")} on ${all.length > 2 ? `all ${all.length}` : "both"} · ${when(first.date)}`}>
        {whole && <Menu trigger={<Button icon="arrow-up-from-bracket" disabled={busy}>Export</Button>} items={[{ title: "PDF", onClick: () => void save("pdf") }, { title: "Web page", onClick: () => void save("html") }]} />}
        {!isTrip && all.map((s) => s && <ButtonLink key={s.uuid} href={`/app/tests/${s.uuid}`}>{name(s, s.side)}</ButtonLink>)}
        {((data?.every((d) => d.mine) ?? false) || manages(role)) && <Menu trigger={<IconButton name="ellipsis" title="More" />} items={[{ title: all.length > 2 ? `Delete all ${all.length} reports…` : all.length < 2 ? "Delete this report…" : "Delete both reports…", danger: true, onClick: () => setDeletes(true) }]} />}
      </PageHeader>
      <Scroll reach width="max-w-[1080px]">
        <div className="flex flex-col gap-6">
          {failed && <Notice text={failed} />}{busy && <Waiting text={doing} />}
          {isCampaign ? <CampaignCard ad={ad} page={page} emails={emails} open={(uuid) => `/app/tests/${uuid}`} /> : isTrip ? <JourneyCard ad={ad} page={page} /> : html ? <><style>{look}</style><div className="rf" dangerouslySetInnerHTML={{ __html: underPage(html) }} /></> : ready && data ? (data.length < 2 ? <Empty icon="code-compare" title="Only one side is left" text="The other report was deleted, so there is nothing to compare." /> : <Empty icon="code-compare" title="These reports can’t be compared" text="One of them has no grade or no written findings. Open each report on its own instead." />)
            : stuck ? <Empty icon="circle-exclamation" title="One side didn’t finish" text="A comparison needs a report from every side. Open the one that stopped to see why." />
            : ready ? <Waiting text="Counting both sides" /> : <>
              <p className="text-fg-2">The comparison appears here when {all.length > 2 ? "every test has" : "both tests have"} a report. You can close this page.</p>
              <div className="grid gap-3.5 md:grid-cols-2">{sides.map((s) => <SideProgress key={s.uuid} s={s} n={s.side} mail={mail} />)}</div>
            </>}
        </div>
      </Scroll>
      <Confirm open={deletes} title={all.length > 2 ? `Delete all ${all.length} reports?` : all.length < 2 ? "Delete this report?" : "Delete both reports?"} text={all.length < 2 ? "It goes away for the whole team, and shared links stop working. It can’t be brought back." : "They go away for the whole team, and shared links stop working. They can’t be brought back."} actions={[{ title: "Delete", danger: true, onClick: () => { setDoing("Deleting"); void act(async () => { for (const s of all) if (s) await call("runs.remove", { team, uuid: s.uuid }); refresh("runs.list"); router.push("/app"); }); } }]} onClose={() => setDeletes(false)} />
    </>
  );
}
