"use client";
// Kept searches: keep a smart search, hear when a finished test matches it, and see its matches without spending credit.
import Link from "next/link";
import { useEffect, useState } from "react";
import { letter } from "@climbos/engine";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day, plural, when } from "@/lib/format";
import { Button, Card, Confirm, Empty, Grade, IconButton, Menu, Notice, PageHeader, Pad, Row, Scroll, Switch, Tag, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { askHref } from "./find";
import { called } from "@/lib/called";

type Plan = Answer<"search.plan">["plan"];
type Kept = Answer<"savedSearches.list">[number];
const TYPE_NAMES: Record<string, string> = { reports: "Report", findings: "Finding", visitors: "Visitor", checks: "Technical check" };

/** On a search's answer: keeps it, so later tests that match ring the bell. */
export function KeepSearch({ query, plan }: { query: string; plan: Plan }) {
  const { team } = useApp(), { data } = useData("savedSearches.list", { team }), { busy, error, act } = useAct();
  const kept = data?.find((s) => s.query.toLowerCase() === query.replace(/\s+/g, " ").trim().toLowerCase());
  return (
    <div className="flex flex-wrap items-center gap-2">
      {kept ? <Link href={`/app/search?saved=${kept.id}`} className="text-meta text-fg-2 hover:underline">Kept. You’ll hear when a new test matches.</Link>
        : <Button size="small" icon="bell" disabled={busy || !data} onClick={() => void act(async () => { await call("savedSearches.save", { team, query, plan }); refresh("savedSearches.list"); })}>{busy ? "Keeping…" : "Keep this search"}</Button>}
      {error && <Notice text={error} />}
    </div>
  );
}

/** The person's kept searches, on the empty search page. */
export function KeptSearches() {
  const { team } = useApp(), { data } = useData("savedSearches.list", { team });
  if (!data?.length) return null;
  return (
    <Card title="Kept searches" note="Checked again for free each time a test finishes.">
      {data.map((s) => <Row key={s.id} title={<Link href={`/app/search?saved=${s.id}`} className="font-medium hover:underline">{s.query}</Link>} note={s.lastAt ? `Last new match ${when(s.lastAt)}` : "No new matches yet"}>{s.news > 0 && <Tag text={`${s.news} new`} tone="green" />}</Row>)}
    </Card>
  );
}

/** One kept search and what it matches today, from the free search only. */
export function KeptSearch({ id }: { id: string }) {
  const { team } = useApp(), { data, error } = useData("savedSearches.results", { team, id }), { busy, error: failed, act } = useAct(), [removing, setRemoving] = useState(false), [gone, setGone] = useState(false);
  const news = data?.news ?? 0;
  useEffect(() => { if (news > 0) void call("savedSearches.change", { team, id, seen: true }).then(() => refresh("savedSearches.list")).catch(() => {}); }, [team, id, news]);
  if (gone || error) return <Empty fill icon="magnifying-glass" title="This search isn’t kept" text={gone ? "It was removed." : error!.message}><Link href="/app/search" className="text-fg-2 hover:underline">Search again</Link></Empty>;
  if (!data) return <div className="p-gutter"><Waiting text="Looking through your tests" /></div>;
  return (
    <>
      <PageHeader title={data.query} subtitle="A kept search. Matches are listed for free; asking again ranks them with Claude">
        <Link href={askHref(data.query)}><Button icon="sparkles">Ask again</Button></Link>
        <Menu trigger={<IconButton name="ellipsis" title="More for this search" />} items={[{ title: "Remove…", danger: true, onClick: () => setRemoving(true) }]} />
      </PageHeader>
      <Scroll>
        <div className="flex flex-col gap-6">
          <Card title="When a new test matches">
            <Row title="Notification" note="Always, in Notifications." />
            <Row title="Email me too"><Switch label="Email me when a new test matches" on={data.email} disabled={busy} onChange={(email) => void act(async () => { await call("savedSearches.change", { team, id, email }); refresh("savedSearches.results", "savedSearches.list"); })} /></Row>
            {failed && <Pad><Notice text={failed} /></Pad>}
          </Card>
          {!data.items.length ? <Empty icon="magnifying-glass" title="No matches yet" text={`climbOS looked through ${plural(data.scanned.reports, "report")} and ${plural(data.scanned.visits, "visit")}.`} /> : (
            <Card title={plural(data.items.length, "match", "matches")}>
              {data.items.map((p, n) => (
                <Row key={`${p.href}-${n}`} title={<span className="flex min-w-0 items-center gap-2"><Link href={p.href} className="min-w-0 font-medium hover:underline">{p.title}</Link>{p.competitor && <Tag text="Competitor" />}</span>} note={<span className="block">{TYPE_NAMES[p.type] ?? p.type} · {called(p)} · {day(p.date)}{p.detail ? ` · ${p.detail}` : ""}</span>}>
                  {p.type === "reports" && p.score !== null && <Grade letter={letter(p.score)} size={26} />}
                </Row>
              ))}
            </Card>
          )}
        </div>
      </Scroll>
      <Confirm open={removing} title="Remove this search?" text="You won’t hear about new matches any more." actions={[{ title: "Remove", danger: true, onClick: () => void act(async () => { await call("savedSearches.remove", { team, id }); refresh("savedSearches.list", "comments.inbox"); setGone(true); }) }]} onClose={() => setRemoving(false)} />
    </>
  );
}
