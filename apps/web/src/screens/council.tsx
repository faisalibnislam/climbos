"use client";
// The Design council: Home, and all its reviews or those of one project.
import { COUNCIL_NOTE } from "@climbos/engine/council-parts";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { call, useAct, useData } from "@/lib/call";
import { useBelongsTo } from "@/lib/where";
import { Button, ButtonLink, Empty, Notice, PageHeader, Scroll, Search, textLink, Waiting } from "@/ui/kit";
import { spends, useApp } from "./app";
import { CouncilRows, useCouncils, type CouncilRow } from "./council-list";

const NEW = "/app/council/new", RECENT = 5;
/** What stands in for a list that can't be read or isn't here yet. Null once it is. */
const waitFor = (q: ReturnType<typeof useCouncils>) => (q.error ? <Notice text={q.error.message} /> : !q.data ? <Waiting text="Loading your reviews" /> : null);

export function CouncilHome() {
  const q = useCouncils(), { role } = useApp(), rows = q.data?.reviews ?? [];
  // While the council is closed for the team, there is nothing to start and nothing to read.
  if (q.error?.code === "forbidden") return <><PageHeader title="Design council" subtitle="Simulated designers review your design" /><Scroll><Notice text={q.error.message} /></Scroll></>;
  return (
    <>
      <PageHeader title="Design council" subtitle="Simulated designers review your design" />
      <Scroll>
        <div className="flex flex-col gap-6">
          <section aria-label="What it is" className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 rounded-card bg-surface-2 px-5 py-4">
            <p data-what className="min-w-0 max-w-[76ch] flex-1 basis-80 text-pretty text-[15px] leading-[23px]">Show five designers a page, a task, a post, an ad or a prototype, and each of them judges it alone. You get what to change first, marked on the pictures, and where they disagree.</p>
            {spends(role) ? <ButtonLink kind="primary" size="large" icon="plus" href={NEW}>Start a review</ButtonLink> : <p className="text-fg-2">Ask a member of your team to start a review.</p>}
          </section>
          {waitFor(q) ?? (rows.length ? <CouncilRows title="Latest reviews" rows={rows.slice(0, RECENT)} action={rows.length > RECENT && <Link href="/app/council/reviews" className={textLink}>All reviews</Link>} />
            : <section className="flex flex-col gap-1"><h2 className="text-section-title">No reviews yet</h2><p className="text-fg-2">They stand here once you start one. <Link href="/app/council/who" className={textLink}>See who sits in the council</Link></p></section>)}
          <p className="text-pretty text-meta text-fg-2">{COUNCIL_NOTE}</p>
        </div>
      </Scroll>
    </>
  );
}

export function CouncilReviews() {
  const host = useSearchParams().get("project") ?? undefined;
  return <ReviewsOf key={host ?? ""} host={host} />;
}
function ReviewsOf({ host }: { host?: string }) {
  const { team, role } = useApp(), q = useCouncils(host), { data: known } = useData("projects.names", host?.startsWith("~") ? { team } : null), [older, setOlder] = useState<{ rows: CouncilRow[]; cursor: string | null } | null>(null), [find, setFind] = useState(""), { busy, error, act } = useAct();
  useBelongsTo(host);
  const wait = waitFor(q), newest = q.data?.reviews ?? [], all = [...newest, ...(older?.rows ?? []).filter((r) => !newest.some((x) => x.uuid === r.uuid))], words = find.trim().toLowerCase(), rows = all.filter((r) => !words || `${r.title} ${r.project ?? ""} ${r.first ?? ""}`.toLowerCase().includes(words)), next = older ? older.cursor : q.data?.cursor ?? null, none = !wait && !all.length;
  const name = host && (all.find((r) => r.host === host)?.project ?? known?.names.find((n) => n.host === host)?.name ?? (host.startsWith("~") ? "Project" : host));
  /** Asks for the next older ones, or after a change for all of those again. */
  const more = (again: boolean) => void act(async () => {
    let cursor = again ? q.data?.cursor ?? null : next; const pages = again ? Math.ceil((older?.rows.length ?? 0) / Math.max(1, newest.length)) : 1, got: CouncilRow[] = again ? [] : [...(older?.rows ?? [])];
    for (let n = 0; n < pages && cursor; n++) { const d = await call("council.list", { team, ...(host ? { host } : {}), cursor }); got.push(...d.reviews); cursor = d.cursor; }
    setOlder({ rows: got, cursor });
  });
  return (
    <>
      <PageHeader title={name || "Reviews"} subtitle={name ? "What the council said, newest first" : "Everything the council has looked at, newest first"} />
      <Scroll center={none}>{wait ?? (none ? <Empty icon="pen-ruler" title="No reviews yet" text={name ? `The council hasn’t looked at anything of ${name}.` : "Once somebody starts a review, it stands here."}>{spends(role) && <ButtonLink kind="primary" href={NEW}>New review</ButtonLink>}</Empty> : <div className="flex flex-col gap-4">
        {all.length > 5 && <Search value={find} onChange={setFind} placeholder="Find a review" />}
        {rows.length ? <CouncilRows rows={rows} changed={older ? () => more(true) : undefined} /> : <Empty icon="magnifying-glass" title="No review matches" text={next ? "Try other words, or show older reviews." : "Try other words."} />}
        {error && <Notice text={error} />}
        {busy ? <Waiting text="Loading older reviews" /> : next && <Button className="w-fit" onClick={() => more(false)}>Show older reviews</Button>}
      </div>)}</Scroll>
    </>
  );
}
