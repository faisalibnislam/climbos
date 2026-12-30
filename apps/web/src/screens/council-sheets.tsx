"use client";
// The Design council, what is done with a finished review: the text for a coding tool, the next review of the same thing, and the link.
import { COUNCIL_MOST, numberedPoints, type CouncilAsk } from "@climbos/engine/council-parts";
import { REVIEW_PICTURES } from "@climbos/engine/review-parts";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { call, Problem, refresh, useAct, useData } from "@/lib/call";
import { COUNCIL_TAKES, councilDraft, councilDraftOf } from "@/lib/council-draft";
import { about, plural } from "@/lib/format";
import { addPictures, removePicture, retryPicture, type Pic } from "@/lib/review-pictures";
import { FileDrop } from "@/ui/file-drop";
import { Button, Copy, Notice, Sheet, TextArea, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { councilHref, type StoredCouncil } from "./council-list";
import { minutesSaid } from "./council-new";
import { PICTURES_OF, PostFields, postFrom, postLacks, type Typed } from "./council-post";
import { ShareSheet } from "./made-page";
import { useSettled } from "./start-parts";

/** The points that a coding tool should still get: not those that are done or not for us. */
export const openRefs = (r: StoredCouncil) => numberedPoints(r).map((p) => p.ref).filter((ref) => !["done", "no"].includes(r.marks[ref]?.as ?? ""));
/** A text for Claude Code, Cursor or another tool that can change the code. Without `refs` it is about every point. */
export function FixSheet({ r, refs, onClose }: { r: StoredCouncil; refs: string[] | null; onClose: () => void }) {
  const { team } = useApp(), [text, setText] = useState<string | null>(null), [error, setError] = useState<string | null>(null), [go, setGo] = useState(0), which = refs?.join();
  useEffect(() => {
    let here = true; setError(null);
    call("council.fix", { team, uuid: r.uuid, ...(which ? { points: which.split(",") } : {}) }).then((x) => { if (here) setText(x.text); }, (e: unknown) => { if (here) setError(e instanceof Problem ? e.message : "The text couldn’t be made. Try again."); });
    return () => { here = false; };
  }, [team, r.uuid, which, go]);
  return (
    <Sheet open title="Fix it with AI" width="max-w-[680px]" onClose={onClose} footer={<><Button onClick={onClose}>Done</Button>{text !== null && <Copy text={text} label="Copy the text" kind="primary" />}</>}>
      <div className="flex flex-col gap-3">
        <p className="text-pretty">Paste this into Claude Code, Cursor or another tool that works on your code. It says where to look, what to change and what has to stay as it is.</p>
        {error ? <Notice text={error}><Button size="small" onClick={() => setGo(go + 1)}>Try again</Button></Notice> : text === null ? <Waiting text="Writing it down" /> : <TextArea label="Text for a coding tool" readOnly rows={16} value={text} onChange={() => {}} className="font-mono !text-[12.5px] leading-5" />}
        <p className="text-meta text-fg-2">climbOS changes nothing by itself. Look at what the tool did before you publish it.</p>
      </div>
    </Sheet>
  );
}

/** The same thing once more, after changes. A review of pictures needs the new ones; everything else is opened again. */
export function NextSheet({ r, onClose }: { r: StoredCouncil; onClose: () => void }) {
  const { team, me } = useApp(), router = useRouter(), { busy, error, act } = useAct(), id = useRef(crypto.randomUUID()), [pics, setPics] = useState<Pic[]>([]), /** Words of a post that were changed here. */ [typed, setTyped] = useState<Partial<Typed>>({}), { data: n, error: lost } = useData("council.next", { team, uuid: r.uuid }), shown = n?.ask.kind === "pictures", ready = pics.flatMap((p) => p.id ?? []), going = pics.filter((p) => !p.refused), waits = !n || (shown && (!ready.length || ready.length < going.length));
  const of = n && n.ask.kind === "pictures" && (n.ask.of === "social" || n.ask.of === "ad") ? n.ask.of : null, was = n?.ask.kind === "pictures" ? n.ask.post : undefined, words: Typed = { where: was?.where ?? "other", text: was?.text ?? "", headline: was?.headline ?? "", button: was?.button ?? "", ...typed }, lack = of && postLacks(of, words);
  const ask: CouncilAsk | null = n ? (n.ask.kind === "pictures" ? { ...n.ask, count: Math.max(1, going.length), ...(of ? { post: postFrom(of, words) } : {}) } : n.ask) : null, asked = ask && JSON.stringify(ask), calm = useSettled(asked), /** The price isn’t asked for at every letter. */ still = Object.keys(typed).length ? calm : asked, { data: cost } = useData("council.cost", still && n ? { team, ask: JSON.parse(still) as CouncilAsk, members: n.members, follows: true } : null);
  const start = () => act(async () => { const made = await call("council.start", { team, uuid: id.current, ask, members: n!.members, follows: n!.follows, title: n!.title, ...(n!.host && !("url" in ask! && ask.kind !== "prototype") ? { host: n!.host } : {}), ...(shown ? { pictures: ready } : {}) }); refresh("council.list"); router.push(councilHref(made.uuid)); onClose(); });
  const change = () => { councilDraft.of(me.id, team); councilDraft.change(() => councilDraftOf(ask!, n!.members, n!.host, { uuid: r.uuid, title: r.title, date: r.createdAt })); router.push("/app/council/new"); };
  return (
    <Sheet open title="Review again" width="max-w-[560px]" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" disabled={busy || waits || Boolean(lack)} onClick={() => void start()}>{busy ? "Starting…" : "Start"}</Button></>}>
      {!n ? lost ? <Notice text={lost.message} /> : <Waiting text="Looking up what was reviewed" /> : <div className="flex flex-col gap-4">
        <p className="text-pretty">{{ page: "climbOS opens the page again. ", flow: "The guide does the task again. ", prototype: "climbOS opens the prototype again. ", pictures: "" }[n.ask.kind]}{n.points.length ? `The same members look at the ${plural(n.points.length, "point")} of this review first and say what became of them. Then each may add two new ones at most.` : "The same members look at it once more."}{n.closed > 0 && " What you marked “Not for us” isn’t raised again."}</p>
        {shown && <div className="flex flex-col gap-2"><h3 className="font-medium">Add the new pictures</h3><FileDrop label="New pictures" accept={REVIEW_PICTURES} limits={of ? `${PICTURES_OF[of]} PNG, JPEG or WebP, 10 MB each` : `Up to ${COUNCIL_MOST.pictures} pictures. PNG, JPEG or WebP, 10 MB each`} files={pics.map((p) => ({ key: p.key, name: p.name, mime: p.mime, size: p.size, progress: p.progress, done: Boolean(p.id), looking: p.looking, error: p.error, retry: Boolean(p.error && !p.refused) }))} onAdd={(files) => addPictures(team, files, pics, setPics, COUNCIL_MOST.pictures, COUNCIL_TAKES)} onRemove={(key) => removePicture(key, setPics)} onRetry={(key) => retryPicture(team, key, setPics)} /></div>}
        {of && <PostFields of={of} value={words} onChange={(part) => setTyped({ ...typed, ...part })} />}{lack && <p className="text-meta text-red">{lack}.</p>}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"><p className="text-fg-2">{cost ? `It takes ${about(cost.credits / 100)} and ${minutesSaid(cost.seconds).replace("About", "about")}.` : "Working out the cost"}</p><Button size="small" kind="ghost" disabled={busy} onClick={change}>Change something first</Button></div>
        {busy && <Waiting text="Starting the review" />}{error && <Notice text={error} />}
      </div>}
    </Sheet>
  );
}

export function ShareCouncil({ r, onClose }: { r: StoredCouncil; onClose: () => void }) {
  const { team } = useApp(), { busy, error, act } = useAct();
  return <ShareSheet what="review" of={{ kind: "council", id: r.uuid }} sees="They see the whole review with its pictures. Marks, notes, owners, comments, questions, the cost and your team stay out." share={r.share} busy={busy} error={error} onClose={onClose} turn={(on) => void act(async () => { await call("council.share", { team, uuid: r.uuid, on }); refresh("council.get"); })} note={r.ask.background ? "Your business brief isn’t shown, but the council read it and may mention what it says." : null} />;
}
