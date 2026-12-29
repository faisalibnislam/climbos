"use client";
// Marketing critics, one review: how far it is while they work, and then what to do first, where they disagree and what each of them said.
import { CRITICS_NOTE, movedSaid, replyKey, replySaid, reviewedWhat, shortAddress, shotName, shotSaid, tallyOf, type Advice, type Compared, type CriticId, type CriticReply, type ReviewAsk, type ReviewMaterial, type Take } from "@climbos/engine";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { download } from "@/lib/download";
import { plural, when } from "@/lib/format";
import { useMac } from "@/lib/mac";
import { useBelongsTo } from "@/lib/where";
import { Button, ButtonLink, cx, Empty, Icon, Menu, Meter, Notice, PageHeader, PANEL, Scroll, Tag, textLink, Waiting, type IconName } from "@/ui/kit";
import { spends, useApp } from "./app";
import { HeldByChat, useAgainBy, whyStopped } from "./chat-app";
import { CommentsPanel, CommentsProvider, CommentsToggle, type Anchor } from "./comments";
import { CastProvider, CriticFace, useCast } from "./critics-cast";
import { DeleteReview, RenameReview } from "./critics-list";
import { addToDraft, draftOf, reviewDraft } from "./critics-new";
import { pointId, settledSaid, TakeOf, type StoredReview } from "./critics-points";
import { Since } from "./critics-since";
import { DoFirst, goTo, PART, ShareSheet } from "./made-page";
import { atWork } from "./made-rows";

type Stored = StoredReview;
const H = PART;
const kindSaid = (ask: ReviewAsk) => reviewedWhat({ ask });
const materialIn = (r: Stored) => JSON.parse(r.material ?? "{}") as Partial<ReviewMaterial>;
/** Whether something of it is read from the web first. */
const reads = (ask: ReviewAsk) => ask.kind === "page" || Boolean(ask.rivals?.length) || (ask.kind !== "question" && Boolean(ask.leadsTo));

export function ReviewPage({ id }: { id: string }) {
  const { team, role } = useApp(), { data: r, error: lost } = useData("reviews.get", { team, uuid: id }, (d) => (!d || ((atWork(d) || d.more === "working") && !d.job) || d.questions.some((q) => q.answer === null && !q.job) ? 2000 : d.job || d.questions.some((q) => q.job) ? 5000 : 0)), mac = useMac(), router = useRouter(), [sheet, setSheet] = useState<"rename" | "delete" | "share" | null>(null), { busy, error, act } = useAct();
  // Where a link from Still to do, the bell or an email leads: one point.
  const linked = useSearchParams().get("point"), [lead, setLead] = useState<Lead | null>(linked ? { ref: linked.replace("-", " "), at: 0 } : null);
  const jump = useCallback((a: Anchor) => { if (a.kind === "point" && a.key) setLead({ ref: a.key, at: Date.now() }); }, []), label = useCallback((a: Anchor) => { if (a.kind !== "point") return "The whole review"; const [critic, n] = (a.key ?? "").split(" "), t = r?.takes.find((x) => x.critic === critic); return (t && (JSON.parse(t.body) as Take).points[Number(n) - 1]?.title) || "A point"; }, [r?.takes]);
  useBelongsTo(r?.host ?? undefined);
  if (lost) return <Empty fill icon="circle-exclamation" title={lost.code === "not_found" ? "This review isn’t here" : "The review can’t be opened"} text={lost.code === "not_found" ? "It was deleted, or it belongs to another team." : lost.message}><ButtonLink href="/app/critics/reviews">All reviews</ButtonLink></Empty>;
  if (!r) return <div className="p-gutter"><Waiting text="Opening the review" /></div>;
  const ask = JSON.parse(r.ask) as ReviewAsk, done = r.status === "done", file = (format: "pdf" | "html") => void act(() => download(`/api/critics/${id}?team=${team}&format=${format}&zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, `${r.title.replace(/[/\\:]/g, "-")} review.${format}`));
  const again = () => { reviewDraft.now = draftOf(ask, r.seats as CriticId[], r.host, { uuid: r.uuid, title: r.title, date: r.createdAt }); reviewDraft.team = team; router.push("/app/critics/new"); if (ask.kind === "picture") void bring(); };
  /** The pictures of this review as files of the next one. They upload like any other, and one that can't be fetched is simply missing in the form. */
  const bring = async () => { const files = await Promise.all((materialIn(r!).shots ?? []).filter((s) => s.device === "picture").map(async (s) => { const got = await fetch(`/api/critics/${id}/${s.id}?team=${team}`).catch(() => null); return got?.ok ? [new File([await got.blob()], `${shotName(s)}.jpg`, { type: "image/jpeg" })] : []; })); addToDraft(team, files.flat()); };
  const page = (
    <>
      <PageHeader title={r.title} subtitle={`${kindSaid(ask)} · ${when(r.createdAt)}${r.by ? ` · ${r.by}` : ""}${mac && done && r.made ? ` · Done by ${r.made.join(" and ")}` : ""}`}>
        {done && <CommentsToggle />}
        {(done || spends(role)) && <Menu trigger={<Button icon="ellipsis" disabled={busy}>More</Button>} items={[
          ...(done ? [{ title: "Export as PDF", icon: "arrow-up-from-bracket" as IconName, onClick: () => file("pdf") }, { title: "Export as a web page", icon: "arrow-up-from-bracket" as IconName, onClick: () => file("html") }] : []), ...(ask.kind === "page" ? [{ title: "Open the page", icon: "arrow-up-right-from-square" as IconName, onClick: () => void window.open(ask.url, "_blank", "noreferrer") }] : []),
          ...(spends(role) ? [...(done || ask.kind === "page" ? [null] : []), { title: "Rename…", icon: "pen" as IconName, onClick: () => setSheet("rename") }, ...(r.mayDelete ? [{ title: "Delete…", icon: "trash" as IconName, danger: true, onClick: () => setSheet("delete") }] : [])] : []),
        ]} />}
        {done && <Button icon="globe" onClick={() => setSheet("share")}>Share</Button>}
        {done && spends(role) && <Button kind="primary" icon="arrows-rotate" onClick={again}>Review again</Button>}
      </PageHeader>
      <div className="flex min-h-0 flex-1"><div className="@container/page flex min-h-0 min-w-0 flex-1 flex-col"><Scroll>
        {(busy || error) && <div className="pb-4">{busy ? <Waiting text="Preparing the file" /> : <Notice text={error!} />}</div>}
        {done && r.advice ? <Result r={r} ask={ask} lead={lead} /> : <Work r={r} ask={ask} />}
      </Scroll></div>{done && <CommentsPanel />}</div>
      {sheet === "rename" && <RenameReview uuid={id} title={r.title} onClose={() => setSheet(null)} />}
      <DeleteReview uuid={id} open={sheet === "delete"} onClose={() => setSheet(null)} onDone={() => router.push("/app/critics/reviews")} />
      {sheet === "share" && <ShareReview r={r} onClose={() => setSheet(null)} />}
    </>
  );
  return <CastProvider own={ask.own}>{done ? <CommentsProvider uuid={id} review label={label} jump={jump}>{page}</CommentsProvider> : page}</CastProvider>;
}
/** A point to open, such as "copy 2", and when it was asked for: the same one can be asked for again. */
type Lead = { ref: string; at: number };

/** Asks once more for what is missing, by whoever had it. What that likely costs: the critics who are missing and the recommendation, or after it an answer for each part that is left. */
function useAgain(r: Stored) {
  const { team } = useApp(), { busy, error, act } = useAct(), { by, sure, pays, choice } = useAgainBy(r.chat), m = materialIn(r), ask = JSON.parse(r.ask) as ReviewAsk, letters = Math.ceil((m.text ?? "").length / 1000) * 1000, late = r.advice !== null;
  const { data: cost } = useData("critics.cost", pays && !late ? { team, seats: Math.max(1, r.seats.length - r.takes.length), letters, page: ask.kind === "page", pages: m.pages?.length ?? 0, rivals: m.rivals?.length ?? 0, pictures: ask.kind === "picture" ? ask.count : 0 } : null), { data: each } = useData("critics.askCost", pays && late ? { team, letters, shots: 0 } : null);
  return { busy: busy || !sure, error, choice: choice(late ? (each === undefined ? undefined : each * r.left.length) : cost?.likely), go: (without?: true) => void act(async () => { await call("critics.again", { team, uuid: r.uuid, ...(without ? { without } : {}), ...by }); refresh("reviews.get", "reviews.list"); }) };
}
/** While it goes on, and when it stopped. */
function Work({ r, ask }: { r: Stored; ask: ReviewAsk }) {
  const { role } = useApp(), { nameOf, titleOf } = useCast(), { busy, error, choice, go } = useAgain(r), mac = useMac(), held = !(r.status === "stopped") && r.job && r.chat ? <Held r={r} /> : null, have = new Set(r.takes.map((t) => t.critic)), n = have.size, all = r.seats.length, stopped = r.status === "stopped", page = reads(ask), steps = all + 1 + (page ? 1 : 0), at = n + (page && r.material ? 1 : 0);
  const doing = page && !r.material ? (ask.kind !== "page" ? "Reading the pages" : ask.pages?.length || ask.rivals?.length ? `Opening the page${ask.pages?.length ? `, its other pages${ask.rivals?.length ? " and the rivals" : ""}` : " and the rivals"}` : "Opening the page on a computer and a phone") : n < all ? (n ? `${n} of ${all} critics have answered` : "The first critic is reading") : "Writing the recommendation";
  return (
    <div className="mx-auto flex max-w-[640px] flex-col gap-6 pt-4">
      {stopped ? <div className="flex flex-col gap-3">
        <Notice tone="amber" text={whyStopped(r.error, r.chat, mac)} />
        <p className="text-pretty text-fg-2">{n ? "What the critics have said is kept. Trying again asks only those who are missing." : "Nobody has answered yet, so nothing is lost."}</p>
        {spends(role) && choice}
        {spends(role) && <div className="flex flex-wrap gap-2"><Button kind="primary" disabled={busy} onClick={() => go()}>Try again</Button>{n >= 2 && n < all && <Button disabled={busy} onClick={() => go(true)}>Finish with these {n}</Button>}</div>}
        {error && <Notice text={error} />}
      </div> : held ?? <div className="flex flex-col gap-2">{at > 0 ? <><Meter label="How far the review is" value={at} total={steps} /><p role="status" className="text-fg-2">{doing}</p></> : <Waiting now text={doing} />}</div>}
      <ul aria-label="Critics" className="divide-y divide-line rounded-card border border-line-2 bg-surface">
        {r.seats.map((s) => { const ok = have.has(s); return <li key={s} className="flex min-h-13 items-center gap-3 px-4 py-2.5"><CriticFace id={s} size={40} /><span className="min-w-0 flex-1"><span className="block font-medium">{nameOf(s)}</span><span className="block text-pretty text-meta text-fg-2">{titleOf(s)}</span></span>{ok ? <Tag text="Done" icon="check" tone="green" /> : <span className="text-meta text-fg-2">{stopped ? "Missing" : held || (page && !r.material) ? "Waiting" : "Reading"}</span>}</li>; })}
      </ul>
      {!stopped && !held && <p className="text-meta text-fg-2">You can leave this page. The review goes on, and you find it under Reviews.</p>}
    </div>
  );
}
/** While a chat app does it, or what comes after the advice. */
function Held({ r }: { r: Stored }) {
  const { team } = useApp();
  return r.job && r.chat && <HeldByChat job={r.job} app={r.chat} having="this review done" stop={() => call("reviews.halt", { team, uuid: r.uuid })} changed={() => refresh("reviews.get", "reviews.list")} />;
}

function Result({ r, ask, lead }: { r: Stored; ask: ReviewAsk; lead: Lead | null }) {
  const { own, nameOf, titleOf, saidOf } = useCast(), takes = useMemo(() => r.takes.map((t) => JSON.parse(t.body) as Take), [r.takes]), v = JSON.parse(r.advice!) as Advice, m = materialIn(r), [open, setOpen] = useState<string>(takes[0]?.critic ?? ""), t = takes.find((x) => x.critic === open) ?? takes[0]!;
  const show = (critic: string, point?: number) => { setOpen(critic); goTo(point ? pointId(critic, point) : "each-critic"); }, compared = r.compared ? (JSON.parse(r.compared) as Compared) : null, tally = tallyOf(takes, r.marks);
  const led = useRef<Lead | null>(null), replies = useMemo(() => r.replies.flatMap((x) => (JSON.parse(x) as CriticReply | null) ?? []), [r.replies]), waits = (about: number, critic: string) => r.left.includes(replyKey(about, critic));
  useEffect(() => { const [critic, n] = lead?.ref.split(" ") ?? []; if (!lead || led.current === lead || !takes.some((x) => x.critic === critic && x.points[Number(n) - 1])) return; led.current = lead; show(critic!, Number(n)); });
  const rests = v.rests_on.map((ref) => { const [critic, n] = ref.split(" "); return { critic: critic!, n: Number(n) }; }).filter((x, i, all) => all.findIndex((y) => y.critic === x.critic) === i);
  return (
    <div className="flex flex-col gap-5">
      {m.missed && <Notice tone="amber" text={`${m.missed.map((x) => `${shortAddress(x.url)} couldn’t be read. ${x.why}`).join(" ")} The critics went on without ${m.missed.length > 1 ? "them" : "it"}.`} />}
      <DoFirst v={v} after={movedSaid(v, replies, own) || undefined}>{rests.map((x) => <Button key={`${x.critic}${x.n}`} size="small" kind="ghost" aria-label={`${saidOf(x.critic)}, point ${x.n}`} onClick={() => show(x.critic, x.n)}><CriticFace id={x.critic} size={18} />From {nameOf(x.critic)}</Button>)}</DoFirst>
      {r.job && <section className={PANEL}><h2 className={H}>Still to come</h2><div className="mt-3"><Held r={r} /></div></section>}
      {compared ? <Since c={compared} r={r} takes={takes} show={show} /> : r.left.includes("compared") && !r.job && <Coming r={r} title="Since the last review" text="Looking at what became of the earlier points" />}
      <section className={PANEL}><h2 className={H}>Where they disagree</h2>
        {v.disagreements.length ? <ul className="divide-y divide-line-2">{v.disagreements.map((d, n) => <li key={d.topic} className="flex flex-col gap-2.5 py-4 last:pb-0"><h3 className="text-title">{d.topic}</h3>
          <div className="grid gap-2.5 @min-[640px]/page:grid-cols-2">{[d.first, d.second].map((s) => <button key={s.critic} type="button" onClick={() => show(s.critic)} className="flex flex-col gap-0.5 rounded-control border border-line-2 bg-surface p-3.5 text-left hover:bg-hover"><span className="mb-1 flex items-center gap-2"><CriticFace id={s.critic} size={28} /><span className="min-w-0"><span className="block font-medium">{nameOf(s.critic)}</span><span className="block text-meta text-fg-2">{titleOf(s.critic)}</span></span></span><span className="text-pretty">{s.says}</span>{replies.filter((x) => x.about === n && x.critic === s.critic).map((x) => <span key="reply" className="mt-2.5 block border-t border-line-2 pt-2.5"><span className="block font-medium">{replySaid(x, own)}</span><span className="text-pretty">{x.says}</span></span>)}</button>)}</div>
          {r.more === "working" && [d.first, d.second].some((s) => waits(n, s.critic)) && (r.job ? <p className="text-fg-2">They haven’t answered each other yet.</p> : <Waiting now text="They are reading what the other said" />)}
          {d.settles && <p className="max-w-[76ch] text-pretty"><span className="font-medium">What would settle it:</span> {d.settles}</p>}</li>)}</ul> : <p className="mt-2 text-fg-2">Nobody wanted something the others spoke against.</p>}
        {r.more === "stopped" && !r.left.includes("compared") && <div className="mt-4"><Again r={r} what="Not everybody has answered the other yet." /></div>}
      </section>
      {(v.agree.length > 0 || v.watch.trim()) && <div className={cx("grid gap-5", v.agree.length > 0 && v.watch.trim() && "@min-[820px]/page:grid-cols-2")}>
        {v.agree.length > 0 && <section className={PANEL}><h2 className={H}>What they agree on</h2><ul className="mt-2.5 flex flex-col gap-2.5">{v.agree.map((a) => <li key={a.what} className="flex gap-2.5"><Icon name="circle-check" size={14} className="mt-[3px] text-sage" /><span className="min-w-0"><span className="block text-pretty">{a.what}</span><span className="block text-meta text-fg-2">{a.critics.map(nameOf).join(", ")}</span></span></li>)}</ul></section>}
        {v.watch.trim() && <section className={PANEL}><h2 className={H}>Watch out for</h2><p className="mt-2.5 flex gap-2.5"><Icon name="triangle-exclamation" size={14} className="mt-[3px] text-amber" /><span className="text-pretty">{v.watch}</span></p></section>}
      </div>}
      <section id="each-critic" tabIndex={-1} className={PANEL}><div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"><h2 className={H}>What each critic said</h2>{tally.of > 0 && <p className="tabular-nums text-fg-2">{settledSaid(tally)}</p>}</div>
        <div className="mt-4 grid gap-4 @min-[820px]/page:grid-cols-[260px_minmax(0,1fr)]">
          <ul aria-label="Critics" className="flex flex-col gap-1 @max-[820px]/page:-mx-1 @max-[820px]/page:flex-row @max-[820px]/page:overflow-x-auto @max-[820px]/page:p-1">{takes.map((x) => <li key={x.critic} className="@max-[820px]/page:shrink-0"><button type="button" aria-current={x === t || undefined} onClick={() => setOpen(x.critic)} className={cx("flex min-h-11 w-full items-start gap-2.5 rounded-control px-3 py-2.5 text-left @max-[820px]/page:items-center", x === t ? "bg-press" : "hover:bg-hover")}><CriticFace id={x.critic} size={32} /><span className="min-w-0"><span className="block font-medium">{nameOf(x.critic)}</span><span className="block text-meta text-fg-2">{titleOf(x.critic)}</span><span className="line-clamp-2 text-meta text-fg-2 @max-[820px]/page:hidden">{x.first}</span></span></button></li>)}</ul>
          <TakeOf key={t.critic} t={t} r={r} ask={ask} m={m} />
        </div>
      </section>
      <LookedAt r={r} ask={ask} m={m} />
      <p className="text-meta text-fg-2">{CRITICS_NOTE}</p>
    </div>
  );
}
/** What comes after the advice and isn't there yet. The review can be read meanwhile, and nothing of it is lost when this stops. */
function Coming({ r, title, text }: { r: Stored; title: string; text: string }) {
  return <section className={PANEL}><h2 className={H}>{title}</h2><div className="mt-3">{r.more === "working" ? <Waiting now text={text} /> : <Again r={r} />}</div></section>;
}
/** Why it stopped, and another try. It asks for everything that is missing, so it stands on the page once. */
function Again({ r, what }: { r: Stored; what?: string }) {
  const { role } = useApp(), { busy, error, choice, go } = useAgain(r), mac = useMac();
  return <div className="flex max-w-[640px] flex-col gap-2.5"><Notice tone="amber" text={[what, whyStopped(r.error, r.chat, mac), "The advice isn’t touched by it."].filter(Boolean).join(" ")} />{error && <Notice text={error} />}{spends(role) && <>{choice}<Button size="small" className="w-fit" disabled={busy} onClick={() => go()}>Try again</Button></>}</div>;
}
function LookedAt({ r, ask, m }: { r: Stored; ask: ReviewAsk; m: Partial<ReviewMaterial> }) {
  const { team } = useApp(), words = ask.kind === "page" ? "" : ask.kind === "question" ? ask.question : ask.text ?? "", side = [...(ask.kind === "page" ? (m.pages ?? []).map((p) => p.url) : [])], leads = ask.kind === "page" ? undefined : m.pages?.[0]?.url;
  const shots = [...(m.shots ?? []).filter((s) => r.shots.includes(s.id)).map((s) => ({ id: s.id, said: shotSaid(s, m) })), ...(m.rivals ?? []).filter((x) => r.shots.includes(x.id)).map((x) => ({ id: x.id, said: `${shortAddress(x.url)}, computer` }))];
  return (
    <section className={PANEL}><h2 className={H}>What they looked at</h2>
      {ask.kind === "page" ? <p className="mt-1 break-all text-fg-2">{m.url ?? ask.url}</p> : words && <p className="mt-2.5 max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-control border border-line-2 bg-surface p-4" tabIndex={0} dir="auto">{words}</p>}
      {([["More pages", side], ["Leads to", leads ? [leads] : []], ["Rivals", (m.rivals ?? []).map((x) => x.url)]] as const).map(([name, all]) => all.length > 0 && <p key={name} className="mt-2.5 break-words"><span className="font-medium">{name}:</span> {all.map((url, n) => <span key={url}>{n > 0 && ", "}<a href={url} target="_blank" rel="noreferrer nofollow" className={textLink}>{shortAddress(url)}</a></span>)}</p>)}
      {ask.about && <p className="mt-2.5 max-w-[76ch] text-pretty"><span className="font-medium">Background:</span> <bdi>{ask.about}</bdi></p>}
      {ask.brief && <details className="mt-2.5"><summary className="cursor-pointer font-medium">Read with the business brief, as it was then</summary><p className="mt-2 max-w-[76ch] whitespace-pre-line text-pretty">{ask.brief}</p></details>}
      {shots.length > 0 && <ul className="mt-3.5 flex items-start gap-4 overflow-x-auto pb-1">{shots.map((s) => <li key={s.id} className="shrink-0"><a href={`/api/critics/${r.uuid}/${s.id}?team=${team}`} target="_blank" rel="noreferrer" className="block rounded-control">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/api/critics/${r.uuid}/${s.id}?team=${team}`} alt={s.said} loading="lazy" className="h-48 w-auto rounded-control border border-line-2 bg-surface" /><span className="mt-1.5 block max-w-[300px] break-words text-meta text-fg-2">{s.said}</span></a></li>)}</ul>}
    </section>
  );
}
function ShareReview({ r, onClose }: { r: Stored; onClose: () => void }) {
  const ask = JSON.parse(r.ask) as ReviewAsk, /** What the critics were told besides, which a link leaves out. */ unseen = [...(ask.about ? ["background"] : []), ...(ask.brief ? ["business brief"] : [])], many = unseen.length > 1, notes = [...(unseen.length ? [`Your ${unseen.join(" and your ")} ${many ? "aren’t" : "isn’t"} shown, but the critics read ${many ? "them" : "it"} and may mention what ${many ? "they say" : "it says"}.`] : []), ...(ask.rivals?.length ? ["Rivals are named and quoted, without their screens."] : [])], { team } = useApp(), { busy, error, act } = useAct();
  return <ShareSheet what="review" of={{ kind: "review", id: r.uuid }} sees="They see the whole review and what was reviewed. Marks, comments, questions, the cost and your team stay out." share={r.share} busy={busy} error={error} onClose={onClose} turn={(on) => void act(async () => { await call("reviews.share", { team, uuid: r.uuid, on }); refresh("reviews.get"); })}
    note={notes.join(" ") || null} />;
}
