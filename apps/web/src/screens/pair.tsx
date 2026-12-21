"use client";
// Two tests with the same visitors, side by side. An ad and its landing page are one journey instead.
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { everyVisit, faceUrl, figureCss, colorsOn, KINDS, versusCss, versusFigures, versusManyCss, versusManyFigures, type Relation, type Run, type SubjectType, type Visit } from "@climbos/engine";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { download } from "@/lib/download";
import { money, plural, when } from "@/lib/format";
import { isOver as over } from "@/lib/journey";
import { Button, ButtonLink, Confirm, Empty, IconButton, Menu, Meter, Notice, PageHeader, Scroll, Tip, Waiting } from "@/ui/kit";
import { manages, useApp } from "./app";
import { JourneyCard, type JourneyPart } from "./journey-card";

type Side = Answer<"runs.list">[number];
const look = colorsOn(".rf") + figureCss + versusCss + versusManyCss;
/** An email test, read in an inbox: its versions are its original subject line and the options tested beside it. */
const inInbox = (s: Pick<Side, "subject">) => Boolean(s.subject && KINDS[s.subject as SubjectType]?.inbox);
export const pairName = (a: Pick<Side, "host" | "relation" | "subject">, b?: Pick<Side, "host">, sides = 2) => (a.relation === "adToPage" ? `${a.host}, ad to page` : a.relation === "versions" ? (inInbox(a) ? `${a.host}, subject lines` : `${a.host}, two versions`) : sides > 2 ? `${a.host} and ${sides - 1} competitors` : `${a.host} and ${b?.host ?? "a competitor"}`);
/** What side `n` is called, the way the comparison names it. */
export const sideName = (s: Pick<Side, "host" | "relation" | "subject">, n: number) => (s.relation === "adToPage" ? (n ? "The landing page" : "The ad") : s.relation !== "versions" ? s.host : inInbox(s) ? (n ? `Option ${"AB"[n - 1]}` : "Original") : `Version ${n ? "B" : "A"}`);
/** The comparison's figures: an email's start with what its readers did in the inbox. */
export const pairHtml = (runs: Run[], relation: Relation | null) => (runs.length > 2 ? versusManyFigures(runs, (f) => faceUrl(f), relation ?? "competitor") : runs.length === 2 && relation ? versusFigures(runs[0]!, runs[1]!, relation, (f) => faceUrl(f)) : "");

/** One side while the comparison waits: its name, an email's subject line (whole in a tooltip when cut off), how far it got and what it used. */
export function SideProgress({ s, n, mail }: { s: Side; n: number; mail: boolean }) {
  const name = sideName(s, n);
  return (
    <section className="flex flex-col gap-3 rounded-card border border-line-2 p-4">
      <div><h2 className="text-section-title">{name}</h2>{mail && s.title && <Tip text={s.title}><p className="truncate font-medium">{s.title}</p></Tip>}<p className="text-fg-2">{{ queued: "Waiting to start", running: s.done ? `${s.done} of ${plural(s.visitors, mail ? "reader" : "visitor")} done` : "Getting ready", paused: "Paused. Open it to continue.", finished: "The report is ready", failed: "It didn’t finish", interrupted: "It was stopped" }[s.status]}</p></div>
      <Meter value={s.status === "finished" ? s.visitors : s.done} total={s.visitors} label={`Progress of ${name}`} /><p className="text-meta tabular-nums text-fg-2">{money(s.cost ?? s.charged)} used</p>
    </section>
  );
}

export function Pair({ id }: { id: string }) {
  const { team, role } = useApp(), router = useRouter(), [done, setDone] = useState(false), { data: list, error: lost } = useData("runs.list", { team, limit: 200 }, done ? undefined : 4000);
  const sides = useMemo(() => (list ?? []).filter((r) => r.pair === id).sort((a, b) => a.side - b.side), [list, id]), trip = sides[0]?.relation === "adToPage";
  // A journey is counted from the moment its ad test is over, and followed until both tests are.
  const ready = sides.length >= 2 ? (trip ? over(sides[0]!) : sides.every((s) => s.status === "finished")) : list !== undefined, settled = trip ? sides.every(over) : ready;
  // An old comparison isn't in the list any more, so it is asked for directly.
  const { data, error } = useData("runs.pair", ready ? { team, pair: id } : null), { busy, error: failed, act } = useAct(), [deletes, setDeletes] = useState(false);
  useEffect(() => setDone(settled), [settled]);
  // What was read before a side ended lacks its report.
  const stand = trip ? sides.map((s) => `${s.uuid} ${s.status}`).join() : "", stood = useRef("");
  useEffect(() => { if (stood.current && stand && stood.current !== stand) refresh("runs.pair"); stood.current = stand; }, [stand]);
  const runs = useMemo(() => data?.map((d) => { const run = JSON.parse(d.body) as Run; return { ...run, visits: everyVisit(run.setup, d.visits.map((v) => JSON.parse(v.body) as Visit)) }; }), [data]);
  const html = useMemo(() => (runs && data![0]!.relation !== "adToPage" ? pairHtml(runs, data![0]!.relation) : ""), [runs, data]);
  if (error ?? lost) return <Empty fill icon="circle-exclamation" title="This comparison isn’t here" text="It was deleted, or it belongs to another team."><ButtonLink href="/app">New test</ButtonLink></Empty>;
  const first = data?.[0] ?? sides[0], second = data?.[1] ?? sides[1], all = data ?? sides;
  if (!first) return <div className="p-gutter"><Waiting text="Opening the comparison" /></div>;
  const save = (format: "pdf" | "html") => act(() => download(`/api/export/${id}?pair=1&team=${team}&format=${format}`, `${first.host} ${first.relation === "adToPage" ? "ad to page" : "comparison"}.${format}`)), name = sideName, mail = inInbox(first);
  const isTrip = first.relation === "adToPage", part = (n: number): JourneyPart | null => {
    const at = data?.findIndex((d) => d.side === n) ?? -1, read = data?.[at], info = sides.find((s) => s.side === n) ?? read;
    // A run read before its test ended waits for the newer one.
    return info ? { info, run: read && read.status === info.status ? runs![at]! : null } : null;
  };
  const ad = isTrip ? part(0) : null, page = isTrip ? part(1) : null, whole = isTrip ? Boolean(ad?.info.status === "finished" && page && over(page.info)) : Boolean(html);
  const stuck = sides.length >= 2 && sides.every(over) && !ready;
  return (
    <>
      <PageHeader width="max-w-[1080px]" project={first.host} title={pairName(first, second, all.length)} subtitle={isTrip ? `Whoever clicks the ad goes on to the page it opens · ${when(first.date)}` : `The same ${mail ? "readers" : "visitors"} on ${all.length > 2 ? `all ${all.length}` : "both"} · ${when(first.date)}`}>
        {whole && <Menu trigger={<Button icon="arrow-up-from-bracket" disabled={busy}>Export</Button>} items={[{ title: "PDF", onClick: () => void save("pdf") }, { title: "Web page", onClick: () => void save("html") }]} />}
        {!isTrip && all.map((s, n) => s && <ButtonLink key={s.uuid} href={`/app/tests/${s.uuid}`}>{name(s, n)}</ButtonLink>)}
        {((data?.every((d) => d.mine) ?? false) || manages(role)) && <Menu trigger={<IconButton name="ellipsis" title="More" />} items={[{ title: all.length > 2 ? `Delete all ${all.length} reports…` : all.length < 2 ? "Delete this report…" : "Delete both reports…", danger: true, onClick: () => setDeletes(true) }]} />}
      </PageHeader>
      <Scroll width="max-w-[1080px]">
        <div className="flex flex-col gap-6">
          {failed && <Notice text={failed} />}{busy && <Waiting text="Preparing the file" />}
          {isTrip ? <JourneyCard ad={ad} page={page} /> : html ? <><style>{look}</style><div className="rf" dangerouslySetInnerHTML={{ __html: html }} /></> : ready && data ? <Empty icon="code-compare" title="Only one side is left" text="The other report was deleted, so there is nothing to compare." />
            : stuck ? <Empty icon="circle-exclamation" title="One side didn’t finish" text="A comparison needs a report from every side. Open the one that stopped to see why." />
            : ready ? <Waiting text="Counting both sides" /> : <>
              <p className="text-fg-2">The comparison appears here when {all.length > 2 ? "every test has" : "both tests have"} a report. You can close this page.</p>
              <div className="grid gap-3.5 md:grid-cols-2">{sides.map((s, n) => <SideProgress key={s.uuid} s={s} n={n} mail={mail} />)}</div>
            </>}
        </div>
      </Scroll>
      <Confirm open={deletes} title={all.length > 2 ? `Delete all ${all.length} reports?` : all.length < 2 ? "Delete this report?" : "Delete both reports?"} text={all.length < 2 ? "It goes away for the whole team, and shared links stop working. It can’t be brought back." : "They go away for the whole team, and shared links stop working. They can’t be brought back."} actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { for (const s of all) if (s) await call("runs.remove", { team, uuid: s.uuid }); refresh("runs.list"); router.push("/app"); }) }]} onClose={() => setDeletes(false)} />
    </>
  );
}
