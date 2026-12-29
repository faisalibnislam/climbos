"use client";
// Marketing critics, what is still to do: the open points of every project's newest review.
import { EFFORT_SAID, type PointEffort } from "@climbos/engine";
import Link from "next/link";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { plural } from "@/lib/format";
import { Card, cx, Empty, Icon, IconButton, Notice, PageHeader, Scroll, textLink, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";
import { CastProvider, CriticFace, useCast } from "./critics-cast";
import { reviewHref, reviewsHref } from "./critics-list";

type Todo = Answer<"reviews.todo">;
type Project = Todo["projects"][number];
/** How many points Home shows. The rest have a page of their own. */
export const ON_HOME = 8;
export const pointHref = (uuid: string, critic: string, n: number) => `${reviewHref(uuid)}?point=${critic}-${n}`;

/** The points of one project's review, by the critics who sat at it. */
const Points = (x: { p: Project; points: Project["points"] }) => <CastProvider own={x.p.own}><PointRows {...x} /></CastProvider>;
function PointRows({ p, points }: { p: Project; points: Project["points"] }) {
  const { team, role } = useApp(), { nameOf } = useCast(), { busy, error, act } = useAct();
  return <>
    {points.map((x) => <div key={`${x.critic}${x.point}`} className="flex items-center gap-1 pr-2 hover:bg-surface-2">
      <Link href={pointHref(p.uuid, x.critic, x.point)} className="flex min-h-13 min-w-0 flex-1 items-center gap-3 px-4 py-2 outline-offset-[-2px]"><CriticFace id={x.critic} size={28} /><span className="min-w-0 flex-1"><span className="block text-pretty">{x.title}</span><span className="block text-meta text-fg-2">{[nameOf(x.critic), ...(x.effort ? [EFFORT_SAID[x.effort as PointEffort]] : []), ...(x.later ? ["For later"] : [])].join(" · ")}</span></span></Link>
      {spends(role) && <IconButton name="check" kind="ghost" title="Done" aria-label={`Done: ${x.title}`} disabled={busy} onClick={() => void act(async () => { await call("reviews.mark", { team, uuid: p.uuid, critic: x.critic, point: x.point, as: "done" }); refresh("reviews.todo", "reviews.list", "reviews.get"); })} />}
    </div>)}
    {error && <div className="p-3"><Notice text={error} /></div>}
  </>;
}
/** One project: what its newest review says to do first, and the points under it. */
function Group({ p, points, level: H = "h3" }: { p: Project; points: Project["points"]; level?: "h2" | "h3" }) {
  return (
    <section aria-label={p.name} className="rounded-card border border-line-2 bg-surface">
      <div className="flex flex-col gap-0.5 border-b border-line-2 px-4 py-3">
        <div className="flex items-baseline justify-between gap-3"><H className="min-w-0 truncate font-medium"><Link href={reviewsHref(p.host)} className="rounded-tiny hover:underline">{p.name}</Link></H><span className="shrink-0 text-meta tabular-nums text-fg-2">{p.open} open</span></div>
        {p.first && <p className="text-pretty text-fg-2"><span className="font-medium">First:</span> <Link href={reviewHref(p.uuid)} className={textLink}>{p.first}</Link></p>}
      </div>
      <div className="divide-y divide-line"><Points p={p} points={points} /></div>
    </section>
  );
}
/** On Home: the first few open points. Nothing at all when nothing is open. */
export function StillToDo() {
  const { team } = useApp(), { data } = useData("reviews.todo", { team, most: ON_HOME }, 60_000);
  const later = data?.projects.reduce((n, p) => n + p.later, 0) ?? 0;
  if (!data || (!data.open && !later)) return null;
  if (!data.open) return <p><Link href="/app/critics/todo" className={textLink}>{plural(later, "point")} for later</Link></p>;
  let room = ON_HOME;
  const shown = data.projects.flatMap((p) => { const points = p.points.filter((x) => !x.later).slice(0, room); room -= points.length; return points.length ? [{ p, points }] : []; });
  return (
    <section aria-labelledby="todo" className="flex flex-col gap-2"><div className="flex items-center justify-between gap-3"><h2 id="todo" className="text-section-title">Still to do</h2>{(data.open > ON_HOME || later > 0 || data.more) && <Link href="/app/critics/todo" className={textLink}>{data.open > ON_HOME ? `All ${data.open} points` : later ? `${later} for later` : "Show all"}</Link>}</div>
      <div className={cx("grid gap-3", shown.length > 1 && "@min-[900px]/page:grid-cols-2 @min-[900px]/page:items-start")}>{shown.map((x) => <Group key={x.p.host} {...x} />)}</div>
    </section>
  );
}
export function TodoPage() {
  const { team } = useApp(), { data, error } = useData("reviews.todo", { team }, 60_000), projects = (data?.projects ?? []).filter((p) => p.points.length || p.open), later = projects.flatMap((p) => { const points = p.points.filter((x) => x.later); return points.length ? [{ p, points }] : []; }), open = projects.filter((p) => p.open), none = Boolean(data) && !open.length && !later.length;
  return (
    <>
      <PageHeader title="Still to do" subtitle={data ? `${plural(data.open, "open point")}, from the newest review of each project` : "Open points from the newest review of each project"} />
      <Scroll center={none}>{!data ? (error ? <Notice text={error.message} /> : <Waiting text="Gathering what is open" />) : none ? <Empty icon="circle-check" title="Nothing is open" text="Points that critics ask you to change stand here until you mark them." /> : <div className="flex flex-col gap-5">
        {open.map((p) => { const points = p.points.filter((x) => !x.later); return points.length ? <Group key={p.host} p={p} points={points} level="h2" /> : <p key={p.host}><Link href={reviewHref(p.uuid)} className={textLink}>{p.name}</Link> has {plural(p.open, "open point")}.</p>; })}
        {later.length > 0 && <Card title="For later">{later.map(({ p, points }) => <Points key={p.host} p={p} points={points} />)}</Card>}
        {data.more && <p className="text-meta text-fg-2">Older projects aren’t shown here. Their points stand on their reviews.</p>}
      </div>}</Scroll>
    </>
  );
}
