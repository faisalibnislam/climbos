"use client";
// Marketing critics, what one critic said: each point with its proof, and what the team made of it. Marks are quiet, so that the advice stays what people read.
import { EFFORT_SAID, MARK_NAMES, MOST_NOTE, pageSaid, shotName, type CriticPoint, type MarkAs, type PointTally, type ReviewAsk, type ReviewMaterial, type Take } from "@climbos/engine";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useAutosave } from "@/lib/autosave";
import { call, refresh, useAct, type Answer } from "@/lib/call";
import { when } from "@/lib/format";
import { passToCopy } from "@/lib/copy-draft";
import { Button, cx, Icon, IconButton, Notice, TextArea, type IconName } from "@/ui/kit";
import { spends, useApp } from "./app";
import { CommentButton } from "./comments";
import { CriticFace, useCast } from "./critics-cast";
import { AskCritic, type Asking } from "./critics-ask";
import { goTo } from "./made-page";
import { useTools } from "./tool-switch";

export type StoredReview = NonNullable<Answer<"reviews.get">>;
/** Where a point stands on the page of its review. */
export const pointId = (critic: string, n: number) => `point-${critic}-${n}`;
/** "2 of 9 done", with what waits and what was turned down. */
export const settledSaid = (t: PointTally) => [`${t.done} of ${t.of} done`, ...(t.later ? [`${t.later} for later`] : []), ...(t.no ? [`${t.no} not for us`] : [])].join(" · ");
type Mark = StoredReview["marks"][string];
const MARKS: { as: MarkAs; icon: IconName }[] = [{ as: "done", icon: "check" }, { as: "later", icon: "clock" }, { as: "no", icon: "xmark" }];

/** Below a point: Done, Later or Not for us for a change, and beside it what else can be done with the point. Pressed again, a mark is gone and the point is open once more. */
function Below({ r, critic, n, title, change, children }: { r: StoredReview; critic: string; n: number; title: string; change: boolean; children: React.ReactNode }) {
  const { team, role } = useApp(), kept: Mark | undefined = r.marks[`${critic} ${n}`], { busy, error, act } = useAct(), /** What was pressed, until the answer is here. */ [wanted, setWanted] = useState<MarkAs | null | undefined>(undefined), [writes, setWrites] = useState(false), as = busy && wanted !== undefined ? wanted : kept?.as ?? null, may = spends(role);
  const set = (to: MarkAs) => { const next = as === to ? null : to; setWanted(next); if (!next) setWrites(false); void act(async () => { await call("reviews.mark", { team, uuid: r.uuid, critic, point: n, as: next }); refresh("reviews.get", "reviews.list", "reviews.todo"); }); };
  return (
    <div className="flex flex-col gap-1.5 pt-0.5">
      <div className="-mx-2.5 flex flex-wrap items-center justify-between gap-1">
        {change && may && <div role="group" aria-label={`Settle “${title}”`} className="flex flex-wrap gap-1">{MARKS.map((m) => <Button key={m.as} size="small" kind="ghost" icon={m.icon} aria-pressed={as === m.as} disabled={busy} className={cx("disabled:!opacity-100", as === m.as && "bg-press !text-fg")} onClick={() => set(m.as)}>{MARK_NAMES[m.as]}</Button>)}</div>}
        <div className="flex flex-wrap items-center gap-1">{children}</div>
      </div>
      {error && <Notice text={error} />}
      {kept && <div className="flex min-h-7 flex-wrap items-center gap-x-1 text-meta text-fg-2">{!may && <span className="font-medium">{MARK_NAMES[kept.as]}.</span>}<span>{kept.by ? `${kept.by}, ` : ""}{when(kept.at)}</span>{may && !writes && <Button size="small" kind="ghost" onClick={() => setWrites(true)}>{kept.note ? "Change the note" : "Add a note"}</Button>}</div>}
      {kept && (writes ? <NoteOf r={r} critic={critic} n={n} mark={kept} onClose={() => setWrites(false)} /> : kept.note && <p className="max-w-[72ch] whitespace-pre-wrap break-words rounded-control bg-surface-2 px-3 py-2">{kept.note}</p>)}
    </div>
  );
}
/** The note with a mark, which saves by itself. */
function NoteOf({ r, critic, n, mark, onClose }: { r: StoredReview; critic: string; n: number; mark: Mark; onClose: () => void }) {
  const { team } = useApp(), { text, state, error, type, save } = useAutosave(mark.note ?? "", async (note, leaving) => { await call("reviews.mark", { team, uuid: r.uuid, critic, point: n, as: mark.as, note }, undefined, leaving); refresh("reviews.get"); }, (words) => words.trim().length <= MOST_NOTE), over = text.trim().length > MOST_NOTE;
  return (
    <div className="flex max-w-[560px] flex-col gap-1.5">
      <TextArea label="Note" rows={2} autoFocus className="field-sizing-content min-h-16" placeholder="Why, or what was done" value={text} onChange={type} onBlur={save} aria-invalid={over || undefined} />
      <div className="flex min-h-7 items-center justify-between gap-3">{error ? <Notice text={error} /> : <span role="status" className={cx("text-meta", over ? "text-red" : "text-fg-2")}>{over ? `Keep the note to ${MOST_NOTE} letters, so that it can be saved.` : state === "saving" ? "Saving…" : state === "saved" ? "Saved" : "Your team sees it. Links and PDFs don’t."}</span>}<Button size="small" onClick={() => { save(); onClose(); }}>Close</Button></div>
    </div>
  );
}

/** Whether a point helped, from each person once. It changes nothing in the review: climbOS learns which critics are worth listening to, in numbers alone. */
function Thumbs({ r, critic, n, title }: { r: StoredReview; critic: string; n: number; title: string }) {
  const { team } = useApp(), kept = r.useful[`${critic} ${n}`], { busy, act } = useAct(), [wanted, setWanted] = useState<boolean | null | undefined>(undefined), now = busy && wanted !== undefined ? wanted : kept ?? null;
  const say = (useful: boolean) => { const next = now === useful ? null : useful; setWanted(next); void act(async () => { await call("reviews.rate", { team, uuid: r.uuid, critic, point: n, useful: next }); refresh("reviews.get"); }); };
  return <span role="group" aria-label={`Was “${title}” useful?`} className="inline-flex">{([[true, "thumbs-up", "Useful"], [false, "thumbs-down", "Not useful"]] as const).map(([useful, icon, name]) => <IconButton key={name} name={icon} kind="ghost" title={name} aria-pressed={now === useful} disabled={busy} className={cx("!size-7 disabled:!opacity-100", now === useful && "bg-press !text-fg")} onClick={() => say(useful)} />)}</span>;
}
/** What Copy desk gets of a point, or null when there are no words to work on. */
function forCopy(ask: ReviewAsk, m: Partial<ReviewMaterial>, p: CriticPoint, project: string | null) {
  const goal = `${p.title}. ${p.do}`, quote = p.quote ? { quote: p.quote } : {};
  if (ask.kind === "page") return { url: m.pages?.find((x) => x.id === p.where)?.url ?? m.url ?? ask.url, form: "other" as const, goal, project, ...quote };
  return ask.kind !== "question" && ask.text && !p.where ? { text: ask.text, form: ask.form, goal, project, ...quote } : null;
}

export function TakeOf({ t, r, ask, m }: { t: Take; r: StoredReview; ask: ReviewAsk; m: Partial<ReviewMaterial> }) {
  const { team, role } = useApp(), router = useRouter(), { nameOf, titleOf, shortOf, saidOf } = useCast(), [asking, setAsking] = useState<Asking | null>(null), copies = useTools().some((x) => x.id === "copy") && spends(role), called = (id: string) => pageSaid(m, id), shot = (id: string) => shotName(m.shots?.find((s) => s.id === id) ?? { id, device: "desktop" }).toLowerCase(), group = (kind: CriticPoint["kind"]) => t.points.map((p, i) => ({ p, n: i + 1 })).filter((x) => x.p.kind === kind);
  return (
    <article aria-label={saidOf(t.critic)} className="min-w-0 rounded-card border border-line-2 bg-surface p-5 @max-[640px]/page:p-4">
      <div className="flex items-center gap-3"><CriticFace id={t.critic} size={48} /><div className="min-w-0"><h3 className="text-title">{nameOf(t.critic)}</h3><p className="text-fg-2">{titleOf(t.critic)}</p></div></div><p className="mt-3 max-w-[72ch] text-pretty text-[15px] leading-[22px]">{t.verdict}</p>
      <p className="mt-3 rounded-control bg-surface-2 px-3.5 py-3 text-pretty"><span className="font-medium">Would change first:</span> {t.first}</p>
      {(["change", "keep"] as const).map((kind) => group(kind).length > 0 && <div key={kind} className="mt-5"><h4 className="font-medium text-fg-2">{kind === "change" ? "What to change" : "What to keep"}</h4>
        <ul className="divide-y divide-line-2">{group(kind).map(({ p, n }) => { const settled = r.marks[`${t.critic} ${n}`]?.as, copy = kind === "change" && copies ? forCopy(ask, m, p, r.host) : null; return <li key={n} id={pointId(t.critic, n)} tabIndex={-1} className="flex flex-col gap-1.5 py-3.5">
          <p className="flex gap-2 font-semibold"><Icon name={kind === "keep" || settled === "done" ? "circle-check" : "pen"} size={13} className={cx("mt-[3px]", kind === "keep" || settled === "done" ? "text-sage" : "text-fg-2")} />{p.title}</p>
          <p className="max-w-[72ch] text-pretty">{p.why}</p><p className="max-w-[72ch] text-pretty"><span className="font-medium">{kind === "change" ? "Do:" : "How to keep it:"}</span> {p.do}</p>
          {p.quote && <blockquote className="max-w-[72ch] border-l-2 border-line-3 pl-3 text-fg-2"><span dir="auto" className="block">“{p.quote}”</span></blockquote>}
          {p.where && called(p.where) && <p className="break-all text-meta text-fg-2">On {called(p.where)}</p>}
          {p.screen && r.shots.includes(p.screen) && <a href={`/api/critics/${r.uuid}/${p.screen}?team=${team}`} target="_blank" rel="noreferrer" className="inline-flex min-h-6 w-fit items-center gap-1.5 rounded-tiny text-meta text-sage hover:underline"><Icon name="image" size={12} />See {shot(p.screen)}</a>}
          {p.against && <blockquote className="max-w-[72ch] border-l-2 border-line-3 pl-3 text-fg-2"><span className="font-medium">{called(p.against.rival) ?? "A rival"} says</span> <bdi>“{p.against.quote}”</bdi></blockquote>}
          {kind === "change" && p.effort && <p className="text-meta text-fg-2">{EFFORT_SAID[p.effort]}, their guess</p>}
          <Below r={r} critic={t.critic} n={n} title={p.title} change={kind === "change"}>
            {copy && <Button size="small" kind="ghost" icon="pen" onClick={() => router.push(passToCopy(team, copy))}>Write new words in Copy desk</Button>}
            {spends(role) && <Button size="small" kind="ghost" icon="circle-question" aria-label={`Ask ${shortOf(t.critic)} about “${p.title}”`} onClick={() => { setAsking({ critic: t.critic, point: n }); goTo("ask"); }}>Ask</Button>}
            <Thumbs r={r} critic={t.critic} n={n} title={p.title} />
            <CommentButton anchor={{ kind: "point", key: `${t.critic} ${n}` }} />
          </Below>
        </li>; })}</ul></div>)}
      <div id="ask"><AskCritic r={r} critic={t.critic} titles={t.points.map((p) => p.title)} m={m} asking={asking} setAsking={setAsking} /></div>
    </article>
  );
}
