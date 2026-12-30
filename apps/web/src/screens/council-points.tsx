"use client";
// The Design council, one point of a review: where it is, what is wrong, the smallest change, who says so, and what the team made of it. Closed, it is a line with its number.
import { quoteAdds, wordsSaid } from "@climbos/engine";
import { memberShort, placesOfPoint, pointAt, raisedToo, RANK_SAID, seenSaid, type CouncilPoint, type NumberedPoint, type Rank } from "@climbos/engine/council-parts";
import { MARK_NAMES, MOST_NOTE, type MarkAs } from "@climbos/engine/review-parts";
import { useId, useState, type ReactNode } from "react";
import { useAutosave } from "@/lib/autosave";
import { call, refresh, useAct, useData } from "@/lib/call";
import { when } from "@/lib/format";
import { Avatar } from "@/ui/avatar";
import { Button, cx, Icon, IconButton, Menu, Notice, Tag, TextArea, type IconName } from "@/ui/kit";
import { spends, useApp } from "./app";
import { CommentButton } from "./comments";
import { Faces, Speaker } from "./council-cast";
import type { StoredCouncil } from "./council-list";
import { CloseUp, picturesOf, pictureSrc, PinNumber } from "./council-pins";

/** Where a point stands on the page of its review. */
export const pointId = (ref: string) => `point-${ref.replace(" ", "-")}`;
export const RANK_TONE: Record<Rank, "red" | "amber" | "gray"> = { blocks: "red", hinders: "amber", polish: "gray" };
const split = (ref: string) => { const [member, n] = ref.split(" "); return { member: member as NumberedPoint["member"], point: Number(n) }; };
type Mark = StoredCouncil["marks"][string];
const MARKS: { as: MarkAs; icon: IconName }[] = [{ as: "done", icon: "check" }, { as: "later", icon: "clock" }, { as: "no", icon: "xmark" }];
export type PointWays = { /** Shows a place of it on the pictures, and takes the keyboard there if `go`. */ show: (ref: string, place: number, go: boolean) => void; fix: (refs: string[]) => void; ask: (member: NumberedPoint["member"], point: number) => void };

/** Done, Later or Not for us, and who takes care of it. Pressed again, a mark is gone and the point is open once more. */
function Settle({ r, p }: { r: StoredCouncil; p: NumberedPoint }) {
  const { team, role } = useApp(), kept: Mark | undefined = r.marks[p.ref], { busy, error, act } = useAct(), /** What was pressed, until the answer is here. */ [wanted, setWanted] = useState<MarkAs | null | undefined>(undefined), [writes, setWrites] = useState(false), as = busy && wanted !== undefined ? wanted : kept?.as ?? null, may = spends(role), { data: t } = useData("teams.get", { team });
  const change = (part: { as?: MarkAs | null; owner?: string | null }) => void act(async () => { await call("council.mark", { team, uuid: r.uuid, ...split(p.ref), ...part }); refresh("council.get", "council.list"); });
  const set = (to: MarkAs) => { const next = as === to ? null : to; setWanted(next); if (!next) setWrites(false); change({ as: next }); };
  const owner = r.owners[p.ref], person = t?.people?.find((x) => x.id === owner?.id), name = person?.you ? "You" : owner?.name ?? "", face = owner && <Avatar name={owner.name} picture={person?.picture} size="xs" />;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="-mx-2.5 flex flex-wrap items-center gap-1">
        {may && <div role="group" aria-label={`Settle “${p.point.title}”`} className="flex flex-wrap gap-1">{MARKS.map((m) => <Button key={m.as} size="small" kind="ghost" icon={m.icon} aria-pressed={as === m.as} disabled={busy} className={cx("disabled:!opacity-100", as === m.as && "bg-press !text-fg")} onClick={() => set(m.as)}>{MARK_NAMES[m.as]}</Button>)}</div>}
        {may ? <Menu align="start" trigger={<Button size="small" kind="ghost" icon={owner ? undefined : "user-plus"} disabled={busy || !t} aria-label={`Owner of “${p.point.title}”: ${name || "nobody"}`} className="max-w-52">{face}<span className="truncate">{name || "Give it to somebody"}</span></Button>} items={[...(t?.people ?? []).map((x) => ({ title: x.you ? `${x.name || x.email} (you)` : x.name || x.email, ...(x.id === owner?.id ? { on: true } : {}), onClick: () => change({ owner: x.id }) })), ...(owner ? [null, { title: "Nobody", onClick: () => change({ owner: null }) }] : [])]} />
          : owner && <span className="flex items-center gap-1.5 px-2.5 text-fg-2">{face}{name}</span>}
      </div>
      {error && <Notice text={error} />}
      {kept && <div className="flex min-h-7 flex-wrap items-center gap-x-1 text-meta text-fg-2">{!may && <span className="font-medium">{MARK_NAMES[kept.as]}.</span>}<span>{kept.by ? `${kept.by}, ` : ""}{when(kept.at)}</span>{may && !writes && <Button size="small" kind="ghost" onClick={() => setWrites(true)}>{kept.note ? "Change the note" : kept.as === "no" ? "Say why" : "Add a note"}</Button>}{kept.as === "no" && <span>The next review won’t raise it again.</span>}</div>}
      {kept && (writes ? <NoteOf r={r} at={p.ref} mark={kept} onClose={() => setWrites(false)} /> : kept.note && <p className="max-w-[68ch] whitespace-pre-wrap break-words rounded-control bg-surface-2 px-3 py-2">{kept.note}</p>)}
    </div>
  );
}
/** The note with a mark, which saves by itself. */
function NoteOf({ r, at, mark, onClose }: { r: StoredCouncil; at: string; mark: Mark; onClose: () => void }) {
  const { team } = useApp(), { text, state, error, type, save } = useAutosave(mark.note ?? "", async (note, leaving) => { await call("council.mark", { team, uuid: r.uuid, ...split(at), as: mark.as, note }, undefined, leaving); refresh("council.get"); }, (words) => words.trim().length <= MOST_NOTE), over = text.trim().length > MOST_NOTE;
  return (
    <div className="flex max-w-[560px] flex-col gap-1.5">
      <TextArea label="Note" rows={2} autoFocus className="field-sizing-content min-h-16" placeholder="Why, or what was done" value={text} onChange={type} onBlur={save} aria-invalid={over || undefined} />
      <div className="flex min-h-7 items-center justify-between gap-3">{error ? <Notice text={error} /> : <span role="status" className={cx("text-meta", over ? "text-red" : "text-fg-2")}>{over ? `Keep the note to ${MOST_NOTE} letters, so that it can be saved.` : state === "saving" ? "Saving…" : state === "saved" ? "Saved" : "Your team sees it. Links and PDFs don’t."}</span>}<Button size="small" onClick={() => { save(); onClose(); }}>Close</Button></div>
    </div>
  );
}
/** Whether a point helped, from each person once. It changes nothing in the review. */
function Thumbs({ r, p }: { r: StoredCouncil; p: NumberedPoint }) {
  const { team } = useApp(), kept = r.useful[p.ref], { busy, act } = useAct(), [wanted, setWanted] = useState<boolean | null | undefined>(undefined), now = busy && wanted !== undefined ? wanted : kept ?? null;
  const say = (useful: boolean) => { const next = now === useful ? null : useful; setWanted(next); void act(async () => { await call("council.useful", { team, uuid: r.uuid, ...split(p.ref), useful: next }); refresh("council.get"); }); };
  return <span role="group" aria-label={`Was “${p.point.title}” useful?`} className="inline-flex">{([[true, "thumbs-up", "Useful"], [false, "thumbs-down", "Not useful"]] as const).map(([useful, icon, name]) => <IconButton key={name} name={icon} kind="ghost" title={name} aria-pressed={now === useful} disabled={busy} className={cx("!size-7 disabled:!opacity-100", now === useful && "bg-press !text-fg")} onClick={() => say(useful)} />)}</span>;
}
/** The other places where a fault stands, each once, with how often it is there. */
function alsoIn(p: CouncilPoint, all: ReturnType<typeof picturesOf>) {
  const by = new Map<string, { at: number; name: string; times: number }>();
  placesOfPoint(p).forEach((x, at) => { if (!at) return; const s = all.find((y) => y.id === x.shot); if (!s) return; const old = by.get(x.shot); by.set(x.shot, old ? { ...old, times: old.times + 1 } : { at, name: seenSaid(s, all), times: 1 }); });
  return [...by.values()];
}
/** The ways from a point to its places, beside each other: on the pictures, or in the words of a post. */
export function Where({ r, at, show, children }: { r: StoredCouncil; at: string; show: PointWays["show"]; /** After them. */ children?: ReactNode }) {
  const p = pointAt(r.takes, at)!.point, all = picturesOf(r), s = all.find((x) => x.id === p.shot), more = alsoIn(p, all), words = wordsSaid(p, r.ask), link = "-mx-1.5 inline-flex min-h-7 items-center gap-1.5 rounded-control px-1.5 text-left text-sage hover:bg-hover", name = s && seenSaid(s, all);
  return (s || more.length > 0 || words || children) && (
    <div className="flex flex-wrap items-center gap-x-4 text-meta">
      {words && <button type="button" className={link} aria-label={`Show it: ${words.toLowerCase()}`} onClick={() => show(at, 0, true)}><Icon name="quote-left" size={12} />{words}</button>}
      {s && <button type="button" className={link} aria-label={`Show it on the picture: ${name}`} onClick={() => show(at, 0, true)}><Icon name="image" size={12} />{p.spot ? name : `About the whole picture: ${name}`}</button>}
      {more.map((x) => <button key={x.at} type="button" className={link} onClick={() => show(at, x.at, true)}><Icon name="image" size={12} />Also here: {x.name}{x.times > 1 && ` (${x.times} places)`}</button>)}
      {children}
    </div>
  );
}

/** The same way for a row with little room: one small button that names the place when it is pointed at or read out. */
export function Spot({ r, at, show }: { r: StoredCouncil; at: string; show: PointWays["show"] }) {
  const p = pointAt(r.takes, at)!.point, all = picturesOf(r), s = all.find((x) => x.id === p.shot), words = wordsSaid(p, r.ask);
  return (s || words) && <IconButton name={words ? "quote-left" : "image"} kind="ghost" title={words ? `Show it: ${words.toLowerCase()}` : `Show it on the picture: ${seenSaid(s!, all)}`} className="!-my-1 !size-7" onClick={() => show(at, 0, true)} />;
}

/** A point as a row of the list. Open, it says everything about itself. */
export function PointRow({ r, p, on, open, toggle, ways }: { r: StoredCouncil; p: NumberedPoint; /** Its place is shown now. */ on: boolean; open: boolean; toggle: () => void; ways: PointWays }) {
  const { team, role } = useApp(), id = useId(), { point, ref } = p, as = r.marks[ref]?.as, owner = r.owners[ref], { data: t } = useData("teams.get", { team }), all = picturesOf(r), s = all.find((x) => x.id === point.shot), short = memberShort(p.member), aside = [point.taste && "A matter of taste", point.again && "Still open since the review before"].filter(Boolean).join(" · ");
  return (
    <article id={pointId(ref)} tabIndex={-1} aria-label={`Point ${p.n}: ${point.title}`} className={cx("scroll-mt-4 first:rounded-t-card last:rounded-b-card", on && "shadow-[inset_3px_0_0_var(--leaf)]")}>
      <h3><button type="button" aria-expanded={open} aria-controls={id} onClick={toggle} className="flex min-h-12 w-full items-center gap-3 rounded-card px-4 py-2 text-left outline-offset-[-2px] hover:bg-surface-2">
        <PinNumber n={p.n} />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1"><span className={cx("min-w-0 flex-1 basis-60 text-pretty text-[15px] font-semibold leading-5", (as === "done" || as === "no") && !open && "text-fg-2")}>{point.title}</span><span className="flex shrink-0 items-center gap-2">{as && <Tag text={MARK_NAMES[as]} tone={as === "done" ? "green" : "gray"} />}<Tag text={RANK_SAID[point.rank]} tone={RANK_TONE[point.rank]} /></span></span>
        {!open && owner && <span title={`Given to ${owner.name}`} className="shrink-0"><span className="sr-only">Given to {owner.name}</span><Avatar name={owner.name} picture={t?.people?.find((x) => x.id === owner.id)?.picture} size="xs" /></span>}{!open && <Faces ids={[p.member]} />}<Icon name="chevron-right" size={12} className={cx("text-fg-2 transition-transform duration-150", open && "rotate-90")} />
      </button></h3>
      {open && <div id={id} className="flex flex-col gap-2.5 pb-3 pl-13 pr-4 pt-0.5 @max-[640px]/page:pl-4">
        <p className="max-w-[72ch] text-pretty">{point.seen} {point.matters}</p>
        {quoteAdds(point) && <blockquote dir="auto" className="max-w-[72ch] border-l-2 border-line-3 pl-3 text-pretty text-fg-2">“{point.quote}”</blockquote>}
        <p className="max-w-[72ch] text-pretty rounded-control bg-lime-soft px-3 py-2"><span className="font-semibold">Change:</span> {point.do}</p>
        {point.check && <p className="max-w-[80ch] text-pretty text-meta text-fg-2"><span className="font-medium">How to check it:</span> {point.check}</p>}
        {s && point.spot && <div className="@min-[960px]/page:hidden"><CloseUp s={s} src={pictureSrc(r.uuid, team, s.id)} spot={point.spot} n={p.n} name={seenSaid(s, all)} onOpen={() => ways.show(ref, 0, true)} /></div>}
        <Where r={r} at={ref} show={ways.show}>{aside && <span className="text-fg-2">{aside}</span>}</Where>
        <Speaker id={p.member} size={28} more={p.others.length ? raisedToo(p) : undefined}><Thumbs r={r} p={p} /></Speaker>
        <div className="flex flex-col gap-1 border-t border-line-2 pt-2.5">
          <div className="flex flex-wrap items-center gap-1.5"><Button size="small" icon="sparkles" aria-label={`Fix it with AI: ${point.title}`} onClick={() => ways.fix([ref])}>Fix it with AI</Button>{spends(role) && <Button size="small" icon="message" aria-label={`Ask ${short}`} onClick={() => ways.ask(p.member, split(ref).point)}>Ask {short}</Button>}<CommentButton anchor={{ kind: "point", key: ref }} /></div>
          <Settle r={r} p={p} />
        </div>
      </div>}
    </article>
  );
}
