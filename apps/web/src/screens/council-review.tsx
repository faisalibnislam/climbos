"use client";
// The Design council, one review: how far it is while they work, and then the verdict, the points beside the pictures they are about, and everything else below.
import { AGENDA, COUNCIL_NOTE, memberOf, numberedPoints, placesOfPoint, pointAt, VERDICT_SAID, type Verdict } from "@climbos/engine/council-parts";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useCallback, useMemo, useRef, useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { download } from "@/lib/download";
import { when } from "@/lib/format";
import { useBelongsTo } from "@/lib/where";
import { Button, ButtonLink, Empty, Menu, Notice, PageHeader, Scroll, Waiting, type IconName } from "@/ui/kit";
import { spends, useApp } from "./app";
import { AskMember, type Asking } from "./council-ask";
import { CommentsPanel, CommentsProvider, CommentsToggle, type Anchor } from "./comments";
import { DeleteCouncil, flat, RenameCouncil, type StoredCouncil } from "./council-list";
import { Common, CouncilSince, Discussion, Each, Keeps, Part, Rest } from "./council-more";
import { CouncilPictures, picturesOf, type At } from "./council-pins";
import { PointCard, pointId, type PointWays } from "./council-points";
import { CouncilWork, useOver } from "./council-run";
import { FixSheet, NextSheet, openRefs, ShareCouncil } from "./council-sheets";
import { PART } from "./made-page";
import { atWork } from "./made-rows";

const KIND: Record<StoredCouncil["ask"]["kind"], string> = { page: "Web page", flow: "Task walked through", pictures: "Pictures", prototype: "Prototype" };
/** What a verdict means, for somebody who reads it the first time. */
const MEANS: Record<Verdict, string> = { keep: "It works as it is.", revise: "The design holds, and some things in it need to change.", rework: "The main idea needs another try before the details do.", unclear: "What they were shown isn’t enough to judge it." };

type Open = "rename" | "delete" | "share" | "next";

export function CouncilPage({ id }: { id: string }) {
  const { team } = useApp(), { data, error: lost } = useData("council.get", { team, uuid: id }, (d) => (!d || atWork(d) || d.more === "working" || d.questions.some((q) => q.answer === null) ? 2000 : 0)), r = useMemo(() => data && flat(data), [data]);
  useBelongsTo(r?.host ?? undefined);
  if (lost) return <Empty fill icon="circle-exclamation" title={lost.code === "not_found" ? "This review isn’t here" : "The review can’t be opened"} text={lost.code === "not_found" ? "It was deleted, or it belongs to another team." : lost.message}><ButtonLink href="/app/council/reviews">All reviews</ButtonLink></Empty>;
  return r ? <Review r={r} /> : <div className="p-gutter"><Waiting text="Opening the review" /></div>;
}
function Review({ r }: { r: StoredCouncil }) {
  const { team, role } = useApp(), router = useRouter(), over = useOver(r), [sheet, setSheet] = useState<Open | null>(null), { busy, error, act } = useAct(), done = r.status === "done" && r.advice !== null, may = spends(role), close = () => setSheet(null), address = "url" in r.ask && /^https?:\/\//i.test(r.ask.url) ? r.ask.url : null;
  const file = (format: "pdf" | "html") => void act(() => download(`/api/council/${r.uuid}?team=${team}&format=${format}&zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, `${r.title.replace(/[/\\:]/g, "-")} design review.${format}`)), first = [...(done ? [{ title: "Export as PDF", icon: "arrow-up-from-bracket" as IconName, onClick: () => file("pdf") }, { title: "Export as a web page", icon: "arrow-up-from-bracket" as IconName, onClick: () => file("html") }] : []), ...(address ? [{ title: r.ask.kind === "prototype" ? "Open the prototype" : "Open the page", icon: "arrow-up-right-from-square" as IconName, onClick: () => void window.open(address, "_blank", "noreferrer") }] : [])];
  // Where a comment, the bell or a link leads: one point.
  const linked = useSearchParams().get("point"), [lead, setLead] = useState<Lead | null>(linked ? { ref: linked.replace("-", " "), at: 0 } : null), jump = useCallback((a: Anchor) => { if (a.kind === "point" && a.key) setLead({ ref: a.key, at: Date.now() }); }, []), label = useCallback((a: Anchor) => (a.kind === "point" ? pointAt(r.takes, a.key ?? "")?.point.title ?? "A point" : "The whole review"), [r.takes]);
  const page = (
    <>
      <PageHeader title={r.title} subtitle={`${KIND[r.ask.kind]} · ${when(r.createdAt)}${r.by ? ` · ${r.by}` : ""}`}>
        {done && <CommentsToggle />}
        {(first.length > 0 || may) && <Menu trigger={<Button icon="ellipsis" disabled={busy}>More</Button>} items={[...first, ...(may ? [...(first.length ? [null] : []), { title: "Use it for a new review", icon: "plus" as IconName, onClick: over }, { title: "Rename…", icon: "pen" as IconName, onClick: () => setSheet("rename") }, ...(r.mayDelete ? [{ title: "Delete…", icon: "trash" as IconName, danger: true, onClick: () => setSheet("delete") }] : [])] : [])]} />}
        {done && <Button icon="globe" onClick={() => setSheet("share")}>Share</Button>}
        {done && may && <Button kind="primary" icon="arrows-rotate" onClick={() => setSheet("next")}>Review again</Button>}
      </PageHeader>
      <div className="flex min-h-0 flex-1"><div className="@container/page flex min-h-0 min-w-0 flex-1 flex-col"><Scroll>
        {(busy || error) && <div className="pb-4">{busy ? <Waiting text="Preparing the file" /> : <Notice text={error!} />}</div>}
        {done ? <Result r={r} lead={lead} /> : <CouncilWork r={r} />}
      </Scroll></div>{done && <CommentsPanel />}</div>
      {sheet === "rename" && <RenameCouncil uuid={r.uuid} title={r.title} onClose={close} />}
      <DeleteCouncil uuid={r.uuid} open={sheet === "delete"} onClose={close} onDone={() => router.push("/app/council/reviews")} />
      {sheet === "share" && <ShareCouncil r={r} onClose={close} />}
      {sheet === "next" && <NextSheet r={r} onClose={close} />}
    </>
  );
  return done ? <CommentsProvider uuid={r.uuid} review label={label} jump={jump}>{page}</CommentsProvider> : page;
}
/** A point to open, such as "ui 2", and when it was asked for: the same one can be asked for again. */
type Lead = { ref: string; at: number };
/** What became of the earlier points comes after the rest, which can be read meanwhile. When it stopped it can be asked for again. */
function Coming({ r }: { r: StoredCouncil }) {
  const { team, role } = useApp(), { busy, error, act } = useAct();
  return <Part title="Since the last review">{r.more === "working" ? <Waiting now text="Looking at what became of the earlier points" /> : <div className="flex max-w-[640px] flex-col items-start gap-2.5"><Notice tone="amber" text={`${r.error || "This part stopped before it was done."} The rest of the review isn’t touched by it.`} />{error && <Notice text={error} />}{spends(role) && <Button size="small" disabled={busy} onClick={() => void act(async () => { await call("council.again", { team, uuid: r.uuid }); refresh("council.get"); })}>Try again</Button>}</div>}</Part>;
}

/** Takes the eye and the keyboard to something, once it is drawn and whatever was open before it has let go of the keyboard. */
function bring(find: () => HTMLElement | null | undefined, move: (e: HTMLElement) => void) { setTimeout(() => { const e = find(); if (e) { move(e); e.focus({ preventScroll: true }); } }, 60); }
function Result({ r, lead }: { r: StoredCouncil; lead: Lead | null }) {
  const list = useMemo(() => numberedPoints(r), [r]), pictures = useMemo(() => picturesOf(r), [r]), v = r.advice!, count = useRef(0), box = useRef<HTMLDivElement>(null), { role } = useApp();
  const [shown, setShown] = useState(() => list.map((p) => p.point.shot).find((s) => pictures.some((x) => x.id === s)) ?? pictures[0]?.id ?? ""), [at, setAt] = useState<At | null>(null), [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(list.slice(0, AGENDA).map((p) => p.ref))), [fixes, setFixes] = useState<{ refs: string[] | null } | null>(null), [asking, setAsking] = useState<Asking | null>(null);
  /** Shows a place of a point on the pictures. */
  const show: PointWays["show"] = (ref, place, go) => {
    const where = placesOfPoint(pointAt(r.takes, ref)!.point)[place];
    setAt({ ref, place, n: ++count.current }); if (where && pictures.some((s) => s.id === where.shot)) setShown(where.shot);
    if (go) bring(() => box.current?.querySelector<HTMLElement>(`[data-pin][data-ref="${ref}"][data-place="${place}"]`) ?? box.current?.querySelector<HTMLElement>(`[data-pin-whole][data-ref="${ref}"]`) ?? box.current?.querySelector<HTMLElement>("[role=group]"), () => { const b = box.current!, top = b.getBoundingClientRect(); if (top.top < 0 || top.bottom > innerHeight) b.scrollIntoView({ block: "start" }); });
  };
  /** Opens a point and goes there. */
  const go = (ref: string, place = 0) => { setOpen((now) => new Set([...now, ref])); show(ref, place, false); bring(() => document.getElementById(pointId(ref)), (e) => e.scrollIntoView({ block: "start" })); };
  const toggle = (ref: string) => { if (open.has(ref)) return setOpen(new Set([...open].filter((x) => x !== ref))); setOpen(new Set([...open, ref])); show(ref, 0, false); };
  const led = useRef<Lead | null>(null); useEffect(() => { if (!lead || led.current === lead || !list.some((p) => p.ref === lead.ref)) return; led.current = lead; go(lead.ref); });
  const ways: PointWays = { show, fix: (refs) => setFixes({ refs }), ask: (member, point) => setAsking({ member, point }) };
  const marks = list.map((p) => r.marks[p.ref]?.as), n = (as: string) => marks.filter((m) => m === as).length, settled = marks.some(Boolean) && [`${n("done")} of ${list.length} done`, ...(n("later") ? [`${n("later")} for later`] : []), ...(n("no") ? [`${n("no")} not for us`] : [])].join(" · "), left = openRefs(r), missing = r.missing.flatMap((x) => { const m = memberOf(x); return m ? [`${m.name} (${m.title})`] : []; });
  const cards = (from: number, to?: number) => <div className="flex flex-col gap-3">{list.slice(from, to).map((p) => <PointCard key={p.ref} r={r} p={p} on={at?.ref === p.ref} open={open.has(p.ref)} toggle={() => toggle(p.ref)} ways={ways} />)}</div>, more = list.length > AGENDA;
  const pics = pictures.length > 0 && <CouncilPictures r={r} list={list} shown={shown} at={at} onShown={setShown} onPin={go} />;
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="first" className="rounded-card bg-lime-soft p-6 @max-[640px]/page:p-4">
        <p className="text-pretty text-[15px] leading-[22px]"><span className="font-semibold">{VERDICT_SAID[v.verdict]}.</span> {MEANS[v.verdict]}</p>
        <h2 id="first" className="mt-4 font-medium text-sage">Do this first</h2>
        <p className="mt-1 max-w-[40ch] text-balance text-[26px] font-semibold leading-8 tracking-[-0.01em] @max-[640px]/page:text-[22px] @max-[640px]/page:leading-7">{v.do_first}</p>
        <p className="mt-2 max-w-[76ch] text-pretty text-[15px] leading-[22px]">{v.why}</p>
      </section>
      <div className="flex flex-col gap-2"><p className="max-w-[90ch] text-pretty text-meta text-fg-2">{COUNCIL_NOTE}</p>{missing.length > 0 && <Notice tone="amber" text={`${new Intl.ListFormat("en").format(missing)} didn’t answer this time, so this review is without them.`} />}</div>
      {r.compared ? <CouncilSince r={r} c={r.compared} go={go} /> : r.left.includes("compared") && <Coming r={r} />}
      {list.length ? <div className="grid gap-6 @min-[960px]/page:grid-cols-[minmax(0,1fr)_minmax(0,440px)] @min-[960px]/page:grid-rows-[auto_1fr]">
        <section aria-labelledby="points" className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"><div><h2 id="points" className={PART}>{more ? "Start with these" : "What to change"}</h2>{settled && <p className="tabular-nums text-fg-2">{settled}</p>}</div>{left.length > 1 && <Button size="small" icon="sparkles" onClick={() => setFixes({ refs: left.length === list.length ? null : left })}>{left.length === list.length ? `Fix all ${left.length} with AI` : `Fix the ${left.length} open ones with AI`}</Button>}</div>
          {cards(0, AGENDA)}
        </section>
        {pics && <section aria-labelledby="pictures" className="min-w-0 @min-[960px]/page:col-start-2 @min-[960px]/page:row-span-2 @min-[960px]/page:row-start-1"><div ref={box} className="flex scroll-mt-4 flex-col gap-3 @min-[960px]/page:sticky @min-[960px]/page:top-4"><h2 id="pictures" className={PART}>On the pictures</h2>{pics}</div></section>}
        {more && <section aria-labelledby="after" className="flex min-w-0 flex-col gap-3"><h2 id="after" className={PART}>After that</h2>{cards(AGENDA)}</section>}
      </div> : <><Part title="What to change"><p>The council found nothing to change.</p></Part>{pics && <section aria-labelledby="pictures" className="flex max-w-[720px] flex-col gap-3"><h2 id="pictures" className={PART}>The pictures</h2><div ref={box}>{pics}</div></section>}</>}
      <Keeps r={r} show={show} />
      <Discussion r={r} />
      <Common r={r} />
      <Each r={r} ask={ways.ask} />
      <Rest r={r} />
      {fixes && <FixSheet r={r} refs={fixes.refs} onClose={() => setFixes(null)} />}
      {asking && spends(role) && <AskMember key={asking.member} r={r} asking={asking} onAsking={setAsking} onClose={() => setAsking(null)} />}
    </div>
  );
}
