"use client";
// The lists of the desk tools: Home, all results or a project's, and the projects in the sidebar. The same for each tool; what differs in words stands in lib/desk-words.ts.
import { deskOf, type WorkTool } from "@climbos/engine/desk-parts";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { DESK_WORDS } from "@/lib/desk-words";
import { plural } from "@/lib/format";
import { useMac } from "@/lib/mac";
import { useBelongsTo } from "@/lib/where";
import { Button, ButtonLink, Card, Confirm, Empty, Menu, Notice, PageHeader, Scroll, Search, textLink, Waiting } from "@/ui/kit";
import { type App, spends, useApp } from "./app";
import { atWork, MadeRow, projectsOf, SideList } from "./made-rows";

type WorkLine = Answer<"desk.list">["works"][number];
export const workHref = (tool: WorkTool, uuid: string) => `${deskOf(tool).home}/results/${uuid}`, resultsHref = (tool: WorkTool, host?: string) => `${deskOf(tool).home}/results${host ? `?project=${encodeURIComponent(host)}` : ""}`;
/** What one tool made for the team, asked for often while one is at work. */
export const useWorks = (tool: WorkTool) => { const { team } = useApp(); return useData("desk.list", { team, tool }, (d) => (d?.works.some((w) => atWork(w) && !w.chat) ? 3000 : d?.works.some(atWork) ? 10_000 : 30_000)); };
export const renameWork = (team: App["team"], uuid: string) => async (title: string) => { await call("desk.rename", { team, uuid, title }); refresh("desk.list", "desk.get"); };
export const dropWork = (team: App["team"], uuid: string) => async () => { await call("desk.remove", { team, uuid }); refresh("desk.list"); };

function WorkRows({ tool, rows, title, action }: { tool: WorkTool; rows: WorkLine[]; title?: string; action?: React.ReactNode }) {
  const { team } = useApp(), mac = useMac();
  return <Card title={title} action={action}>{rows.map((r) => <MadeRow key={r.uuid} r={r} href={workHref(tool, r.uuid)} icon={DESK_WORDS[tool].icon} says={atWork(r) ? (!r.chat ? "This takes a minute or two" : mac ? `Waiting for ${r.chat}` : "Not done yet") : r.status === "stopped" ? "Stopped before it was done" : r.first} side={r.by ?? undefined} what="result" rename={renameWork(team, r.uuid)} drop={dropWork(team, r.uuid)} />)}</Card>;
}
/** What stands in for a page when the results can't be read, or aren't here yet. Null once they are. */
const waitFor = (q: ReturnType<typeof useWorks>) => (q.error ? <Notice text={q.error.message} /> : !q.data ? <Waiting text="Loading your results" /> : null);
function First({ tool, title = "No results yet" }: { tool: WorkTool; title?: string }) {
  const { role } = useApp(), w = DESK_WORDS[tool];
  return <Empty icon={w.icon} title={title} text={w.empty}>{spends(role) ? <ButtonLink kind="primary" href={`${deskOf(tool).home}/new`}>{w.start}</ButtonLink> : <p className="text-meta text-fg-2">Ask a member of your team to start one.</p>}</Empty>;
}
const RECENT = 8;
export function DeskHome({ tool }: { tool: WorkTool }) {
  const q = useWorks(tool), wait = waitFor(q), rows = q.data?.works ?? [], none = !wait && !rows.length, w = DESK_WORDS[tool];
  return (
    <>
      <PageHeader title={deskOf(tool).title} subtitle={w.note} />
      <Scroll center={none}>{wait ?? (none ? <First tool={tool} /> : <div className="flex flex-col gap-3"><WorkRows tool={tool} title="Latest results" rows={rows.slice(0, RECENT)} action={rows.length > RECENT && <Link href={resultsHref(tool)} className={textLink}>All {rows.length} results</Link>} />{w.caution && <p className="text-pretty text-meta text-fg-2">{w.caution}</p>}</div>)}</Scroll>
    </>
  );
}
/** All results, or with `?project=` those of one project. */
export function DeskResults({ tool }: { tool: WorkTool }) {
  const q = useWorks(tool), wait = waitFor(q), host = useSearchParams().get("project"), all = (q.data?.works ?? []).filter((r) => !host || r.host === host), [find, setFind] = useState(""), words = find.trim().toLowerCase(), none = !wait && !all.length, name = host && (all[0]?.project ?? (host.startsWith("~") ? "this project" : host));
  const rows = all.filter((r) => !words || `${r.title} ${r.project ?? ""} ${r.first ?? ""}`.toLowerCase().includes(words)), { team, role } = useApp(), router = useRouter(), [deletes, setDeletes] = useState(false), { busy, error, act } = useAct();
  useBelongsTo(host ?? undefined);
  return (
    <>
      <PageHeader title={host ? (all[0]?.project ?? (host.startsWith("~") ? "Project" : host)) : "Results"} subtitle={all.length ? `${plural(all.length, "result")} of ${deskOf(tool).title}, newest first` : `Everything ${deskOf(tool).title} made`}>
        {host && <ButtonLink href={resultsHref(tool)}>All results</ButtonLink>}{host && all.length > 0 && spends(role) && <Menu trigger={<Button icon="ellipsis">More</Button>} items={[{ title: "Delete these results…", icon: "trash", danger: true, onClick: () => setDeletes(true) }]} />}
      </PageHeader>
      <Confirm open={deletes} title={`Delete the results of ${name}?`} text={`This deletes what ${deskOf(tool).title} made for ${name}, with its links, for the whole team. Everything else of the project stays. It can’t be undone.`} busy={busy && "Deleting"} error={error} actions={[{ title: "Delete", danger: true, stays: true, onClick: () => void act(async () => { await call("desk.removeSite", { team, tool, host: host! }); refresh("desk.list", "projects.names"); setDeletes(false); router.push(resultsHref(tool)); }) }]} onClose={() => setDeletes(false)} />
      <Scroll center={none}>{wait ?? (none ? <First tool={tool} title={host ? `No results of ${name} yet` : undefined} /> : <div className="flex flex-col gap-4">
        {all.length > 5 && <Search value={find} onChange={setFind} placeholder="Find a result" />}
        {rows.length ? <WorkRows tool={tool} rows={rows} /> : <Empty icon="magnifying-glass" title="No result matches" text="Try other words." />}
        {q.data?.more && <p className="text-meta text-fg-2">Only the newest are shown.</p>}
      </div>)}</Scroll>
    </>
  );
}
/** In the sidebar, in place of the projects of visitor tests. */
export function DeskProjects({ tool, find }: { tool: WorkTool; find: string }) {
  const { data } = useWorks(tool), works = data?.works ?? [], here = usePathname();
  return <SideList find={find} label="Projects with results" none="No result matches" projects={projectsOf(works).map((p) => ({ ...p, href: resultsHref(tool, p.host) }))} rows={works.map((r) => ({ id: r.uuid, title: r.title, icon: DESK_WORDS[tool].icon, href: workHref(tool, r.uuid) }))} here={(href) => href === here} />;
}
