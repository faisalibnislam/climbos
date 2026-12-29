"use client";
// Marketing critics: Home, all reviews, a project's reviews, and who the critics are.
import { CRITICS, criticOf } from "@climbos/engine";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { plural } from "@/lib/format";
import { useBelongsTo } from "@/lib/where";
import { Button, ButtonLink, Confirm, cx, Empty, Icon, Menu, Notice, PageHeader, Scroll, Search, Segmented, Tabs, textLink, Waiting } from "@/ui/kit";
import Link from "next/link";
import { spends, useApp } from "./app";
import { BriefTab } from "./brief";
import { blankReview, reviewDraft } from "./critics-new";
import { ReviewRows, useReviews } from "./critics-list";
import { StillToDo } from "./critics-todo";

/** A critic's portrait: someone who doesn't exist, and none of the visitors' faces. Their name always stands beside it. */
export function CriticFace({ id, size = 32, className }: { id: string; size?: number; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return criticOf(id) ? <img src={`/critics/${id}.webp`} alt="" width={size} height={size} className={cx("shrink-0 rounded-full bg-surface-2", className)} /> : <span className={cx("grid shrink-0 place-items-center rounded-full bg-surface-2 text-fg-2", className)} style={{ width: size, height: size }}><Icon name="user" size={size * 0.45} /></span>;
}
export const CRITICS_LINE = "These are simulated specialists, played by AI. They don’t speak for real people, and their advice is opinion.";
const NEW = "/app/critics/new", RECENT = 8;
/** What stands in for a page when the reviews can't be read, or aren't here yet. Null once they are. */
function useWait(q: ReturnType<typeof useReviews>) { return q.error ? <Notice text={q.error.message} /> : !q.data ? <Waiting text="Loading your reviews" /> : null; }
const First = () => { const { role } = useApp(); return <Empty icon="bullhorn" title="No reviews yet" text="Give the critics a page, an email, an ad or a question. Four specialists each say what they would change, where they disagree and what to do first.">{spends(role) ? <ButtonLink kind="primary" href={NEW}>New review</ButtonLink> : <p className="text-meta text-fg-2">Ask a member of your team to start one.</p>}</Empty>; };

export function CriticsHome() {
  const q = useReviews(), wait = useWait(q), rows = q.data?.reviews ?? [], none = !wait && !rows.length;
  return (
    <>
      <PageHeader title="Marketing critics" subtitle="Specialists review your marketing" />
      <Scroll center={none}>{wait ?? (none ? <First /> : <div className="flex flex-col gap-6"><StillToDo /><div className="flex flex-col gap-3"><ReviewRows title="Latest reviews" rows={rows.slice(0, RECENT)} action={rows.length > RECENT && <Link href="/app/critics/reviews" className={textLink}>All {rows.length} reviews</Link>} /><p className="text-meta text-fg-2">{CRITICS_LINE}</p></div></div>)}</Scroll>
    </>
  );
}
const KINDS = [{ id: "all", title: "All" }, { id: "page", title: "Pages" }, { id: "text", title: "Texts" }, { id: "picture", title: "Pictures" }, { id: "question", title: "Questions" }] as const;
export function Reviews() {
  const q = useReviews(), wait = useWait(q), all = q.data?.reviews ?? [], [find, setFind] = useState(""), [kind, setKind] = useState<(typeof KINDS)[number]["id"]>("all"), words = find.trim().toLowerCase(), none = !wait && !all.length;
  const rows = all.filter((r) => (kind === "all" || r.kind === kind) && (!words || `${r.title} ${r.project ?? ""} ${r.first ?? ""}`.toLowerCase().includes(words)));
  return (
    <>
      <PageHeader title="Reviews" subtitle={all.length ? `${plural(all.length, "review")}, newest first` : "Everything the critics have looked at"} />
      <Scroll center={none}>{wait ?? (none ? <First /> : <div className="flex flex-col gap-4">
        {all.length > 5 && <div className="flex flex-wrap items-center gap-2"><Search value={find} onChange={setFind} placeholder="Find a review" className="min-w-48 flex-1" /><Segmented label="Kind" value={kind} options={[...KINDS]} onChange={setKind} /></div>}
        {rows.length ? <ReviewRows rows={rows} /> : <Empty icon="magnifying-glass" title="No review matches" text="Try other words, or show every kind." />}
        {q.data?.more && <p className="text-meta text-fg-2">Only the newest {all.length} are shown.</p>}
      </div>)}</Scroll>
    </>
  );
}
/** One project: its reviews and its business brief. What visitors made of it stands in the other tool. */
export function ReviewsOf({ host }: { host: string }) {
  const q = useReviews(), wait = useWait(q), rows = (q.data?.reviews ?? []).filter((r) => r.host === host), { role, team } = useApp(), router = useRouter(), { data: known } = useData("projects.names", host.startsWith("~") ? { team } : null), name = rows[0]?.project ?? (host.startsWith("~") ? known?.names.find((n) => n.host === host)?.name ?? "Project" : host), tab = useSearchParams().get("tab") === "brief" ? "brief" as const : "reviews" as const;
  const [deletes, setDeletes] = useState(false), { busy, error, act } = useAct();
  useBelongsTo(host);
  const start = () => { reviewDraft.now = host.startsWith("~") ? { ...blankReview(), kind: "text", project: host } : { ...blankReview(), url: host }; router.push(NEW); };
  return (
    <>
      <PageHeader title={name} subtitle="What the critics said and what they know" tabs={<Tabs tabs={[{ id: "reviews" as const, title: "Reviews", count: rows.length }, { id: "brief" as const, title: "Business brief" }]} value={tab} onChange={(t) => history.replaceState(null, "", `${location.pathname}${t === "brief" ? "?tab=brief" : ""}`)} />}>{spends(role) && <Menu trigger={<Button icon="ellipsis">More</Button>} items={[{ title: "Delete reviews and brief…", icon: "trash", danger: true, onClick: () => setDeletes(true) }]} />}{spends(role) && <Button size="large" icon="plus" onClick={start}>New review</Button>}</PageHeader>
      <Confirm open={deletes} title={`Delete the reviews of ${name}?`} text="This deletes its reviews by the marketing critics, their links and its business brief, for the whole team. Its visitor tests stay. It can’t be undone." busy={busy && "Deleting"} error={error} actions={[{ title: "Delete", danger: true, stays: true, onClick: () => void act(async () => { await call("reviews.removeSite", { team, host }); refresh("reviews.list", "briefs.list", "briefs.get", "projects.names"); setDeletes(false); router.push("/app/critics/reviews"); }) }]} onClose={() => setDeletes(false)} />
      {tab === "brief" ? <Scroll><BriefTab host={host} /></Scroll> : <Scroll center={!wait && !rows.length}>{wait ?? (rows.length ? <ReviewRows rows={rows} /> : <Empty icon="bullhorn" title={`No reviews of ${name} yet`} text="Start one, or fill in the business brief first so that the critics know what you sell." />)}</Scroll>}
    </>
  );
}
export function CriticsWho() {
  return (
    <>
      <PageHeader title="Critics" subtitle="Eight simulated specialists, four for each review" />
      <Scroll>
        <div className="grid gap-4 @min-[768px]/page:grid-cols-2">
          {CRITICS.map((c) => (
            <article key={c.id} className="flex flex-col gap-3 rounded-card bg-surface-2 p-5">
              <div className="flex items-start gap-3"><CriticFace id={c.id} size={56} /><div className="min-w-0"><h2 className="text-title">{c.name}</h2><p className="font-medium">{c.title}</p><p className="text-pretty text-fg-2">{c.lens}</p></div></div>
              <div><h3 className="font-medium">What they ask</h3><ul className="mt-1 flex list-disc flex-col gap-1 pl-5 marker:text-fg-2">{c.asks.map((a) => <li key={a} className="text-pretty">{a}</li>)}</ul>{c.beside && <p className="mt-1.5 text-pretty"><span className="text-fg-2">With rivals to compare:</span> {c.beside}</p>}</div>
              <div><h3 className="font-medium">What they believe</h3><p className="text-pretty">{c.holds}</p></div>
            </article>
          ))}
        </div>
        <p className="pt-4 text-meta text-fg-2">{CRITICS_LINE}</p>
      </Scroll>
    </>
  );
}
