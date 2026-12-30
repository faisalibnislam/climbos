"use client";
// The Design council, a review while it goes on or after it stopped: what is happening now, what comes after it, who is judging, and the pictures as they come.
import { COUNCIL_SIMULATED, LEAST_MEMBERS, memberOf, postWords, seenSaid, type CouncilAsk } from "@climbos/engine/council-parts";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { call, refresh, useAct } from "@/lib/call";
import { councilDraft, councilDraftOf } from "@/lib/council-draft";
import { plural } from "@/lib/format";
import { Button, Confirm, cx, Icon, Meter, Notice, Tag, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";
import { MemberFace } from "./council-cast";
import type { StoredCouncil } from "./council-list";
import { picturesOf, pictureSrc } from "./council-pins";

const LOOK: Record<CouncilAsk["kind"], string> = { page: "Look at it", flow: "Walk through the task", pictures: "Look at the pictures", prototype: "Look through the prototype" };
/** Puts what was asked back into the form, to change it there. One that didn't get through still comes after the review it followed. */
export function useOver(r: StoredCouncil) { const { team, me } = useApp(), router = useRouter(); return () => { councilDraft.of(me.id, team); councilDraft.change(() => councilDraftOf(r.ask, r.members, r.host, r.status !== "done" && r.follows?.there ? { uuid: r.follows.uuid, title: r.follows.title, date: r.follows.date } : undefined)); router.push("/app/council/new"); }; }

export function CouncilWork({ r }: { r: StoredCouncil }) {
  const { team, role } = useApp(), { busy, error, act } = useAct(), over = useOver(r), [stops, setStops] = useState(false), stopped = r.status === "stopped", may = spends(role), n = r.takes.length, all = r.members.length, missing = r.missing;
  const now = r.now, at = !now || now.step === "opening" || now.step === "walking" ? 0 : now.step === "judging" ? 1 : now.step === "replying" ? 2 : 3, stages = [r.ask.kind === "pictures" && postWords(r.ask).length ? "Look at it and read it" : LOOK[r.ask.kind], "Judge it alone", "Answer each other", "Conclude"], done = n + (at > 0 ? 1 : 0), words = now?.words || "The council is starting";
  const again = (without?: true) => void act(async () => { await call("council.again", { team, uuid: r.uuid, ...(without ? { without } : {}) }); refresh("council.get", "council.list"); });
  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-6">
      {stopped ? <section aria-label="Stopped" className="flex flex-col gap-3">
        <Notice tone="amber" text={r.error || "The review stopped before it was done."} />
        <p className="text-pretty text-fg-2">{n ? "What the members have said is kept. Trying again asks only those who are missing." : r.ask.kind !== "flow" ? "Nobody has judged yet, so nothing is lost." : r.material.shots.length ? "Nobody has judged yet. What the guide did was charged, and it is kept: trying again goes on from there." : "Nobody has judged yet. If the guide had set off, what it did was charged, and trying again sends it off anew."}</p>
        {may && <div className="flex flex-wrap gap-2"><Button kind="primary" disabled={busy} onClick={() => again()}>Try again</Button>{n >= LEAST_MEMBERS && n < all && <Button disabled={busy} onClick={() => again(true)}>Finish with these {n}</Button>}{!n && <Button disabled={busy} onClick={over}>Change it and start over</Button>}</div>}
        {busy && <Waiting text="Starting it again" />}{error && <Notice text={error} />}
      </section> : <section aria-label="Now" className="flex flex-col gap-5">
        {done > 0 ? <div className="flex flex-col gap-2"><Meter label="How far the review is" value={done} total={all + 2} /><p role="status" className="text-[15px] leading-6">{words}</p></div> : <Waiting now text={words} className="[&>p]:!text-[15px] [&>p]:!leading-6 [&>p]:!text-fg" />}
        <ol aria-label="How it goes" className="grid grid-cols-2 gap-x-4 gap-y-3 @min-[640px]/page:grid-cols-4">{stages.map((s, i) => <li key={s} aria-current={i === at ? "step" : undefined} className={cx("flex items-start gap-2", i === at ? "font-medium" : "text-fg-2")}><Icon name={i < at ? "circle-check" : i === at ? "circle-play" : "circle"} size={14} className={cx("mt-[3px]", i <= at ? "text-sage" : "text-fg-3")} /><span>{s}<span className="block text-meta font-normal text-fg-2">{i < at ? "Done" : i === at ? "Now" : "Later"}</span></span></li>)}</ol>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"><p className="min-w-0 flex-1 basis-64 text-pretty text-fg-2">You can leave this page. The review goes on, and you find it under Reviews.</p>{r.mayStop && <Button size="small" icon="stop" onClick={() => setStops(true)}>Stop</Button>}</div>
      </section>}
      {!at && !stopped && <SoFar r={r} />}
      <section className="flex flex-col gap-2"><h2 className="text-section-title">Who sits</h2>
        <ul aria-label="Members" className="grid gap-x-6 rounded-card border border-line-2 bg-surface px-4 py-1.5 @min-[700px]/page:grid-cols-2">
          {r.members.map((id) => { const m = memberOf(id), has = !missing.includes(id), judges = !stopped && now?.member?.includes(id); return <li key={id} data-speaks={id} className="flex min-h-12 items-center gap-3 py-1.5"><MemberFace id={id} size={32} /><span className="min-w-0 flex-1"><span className="block font-medium">{m?.name}</span><span className="block text-pretty text-meta text-fg-2">{m?.title} · {COUNCIL_SIMULATED}</span></span>{has ? <Tag text="Has judged" icon="check" tone="green" /> : <span className={cx("text-meta", judges ? "font-medium" : "text-fg-2")}>{!stopped && r.away.includes(id) ? "Didn’t answer in time" : stopped && n ? "Missing" : judges ? "Judging now" : "Waiting"}</span>}</li>; })}
        </ul>
      </section>
      {(at > 0 || stopped) && <SoFar r={r} />}
      <Confirm open={stops} title="Stop this review?" text={`${n ? `What ${plural(n, "member")} said is kept, and you can go on later.` : "You can start it again later."} You pay for what was done so far.`} cancel="Go on" busy={busy && "Stopping the review"} error={error} actions={[{ title: "Stop the review", danger: true, stays: true, onClick: () => void act(async () => { await call("council.stop", { team, uuid: r.uuid }); refresh("council.get", "council.list"); setStops(false); }) }]} onClose={() => setStops(false)} />
    </div>
  );
}
/** The pictures that are there already. Of a walk each has what the guide did. */
function SoFar({ r }: { r: StoredCouncil }) {
  const { team } = useApp(), all = picturesOf(r), groups = (["desktop", "phone", "picture"] as const).flatMap((d) => { const its = all.filter((s) => s.device === d); return its.length ? [{ d, its }] : []; }), walks = all.some((s) => s.step);
  if (!all.length) return null;
  return (
    <section aria-label="Pictures so far" className="flex flex-col gap-4"><h2 className="text-section-title">{walks ? "The way so far" : "What they look at"}</h2>
      {groups.map(({ d, its }) => <div key={d} className="flex flex-col gap-2">{groups.length > 1 && <h3 className="font-medium text-fg-2">{d === "phone" ? "On a phone" : d === "desktop" ? "On a computer" : "Pictures"}</h3>}
        <ol className={cx("grid gap-x-3 gap-y-4", d === "phone" ? "grid-cols-[repeat(auto-fill,minmax(100px,1fr))]" : "grid-cols-[repeat(auto-fill,minmax(150px,1fr))]")}>{its.map((s) => <li key={s.id} className="min-w-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={pictureSrc(r.uuid, team, s.id)} alt="" className={cx(d === "phone" ? "aspect-[3/5]" : "aspect-[8/5]", "w-full rounded-control border border-line-2 bg-surface-2 object-cover object-top")} />
          <p className="mt-1.5 text-meta font-medium">{seenSaid(s, all)}</p>{s.step?.did && <p className="line-clamp-3 break-words text-meta text-fg-2">{s.step.did}</p>}
        </li>)}</ol></div>)}
    </section>
  );
}
