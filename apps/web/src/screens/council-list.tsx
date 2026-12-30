"use client";
// The Design council: a review as a row, what can be done with it, and the projects that have reviews. Used by the tool's pages and by the sidebar.
import { VERDICT_SAID } from "@climbos/engine/council-parts";
import { useMemo } from "react";
import { call, refresh, useData, type Answer } from "@/lib/call";
import { plural } from "@/lib/format";
import { Card, type IconName } from "@/ui/kit";
import { type App, useApp } from "./app";
import { atWork, DeleteAsk, MadeRow, projectsOf, RenameSheet, SideList } from "./made-rows";

type Got = Answer<"council.get">;
/** A review with what a team made of it, all on one level: what the engine reads of it is a part of its own in the answer. */
export type StoredCouncil = Omit<Got, "review"> & Got["review"];
export const flat = ({ review, ...rest }: Got): StoredCouncil => ({ ...review, ...rest });
export type CouncilRow = Answer<"council.list">["reviews"][number];
export const COUNCIL_ICON: Record<CouncilRow["kind"], IconName> = { page: "globe", flow: "arrow-pointer", pictures: "image", prototype: "mobile-screen" };
export const councilHref = (uuid: string) => `/app/council/reviews/${uuid}`, councilOf = (host: string) => `/app/council/reviews?project=${encodeURIComponent(host)}`;
/** The newest reviews of the team or of one project, asked for often while one is at work. */
export const useCouncils = (host?: string) => { const { team } = useApp(); return useData("council.list", { team, ...(host ? { host } : {}) }, (d) => (d?.reviews.some(atWork) ? 3000 : 30_000)); };

const renames = (team: App["team"], uuid: string, then?: () => void) => async (title: string) => { await call("council.rename", { team, uuid, title }); refresh("council.list", "council.get"); then?.(); };
const drops = (team: App["team"], uuid: string, then?: () => void) => async () => { await call("council.remove", { team, uuid }); refresh("council.list"); then?.(); };
export function RenameCouncil({ uuid, title, onClose }: { uuid: string; title: string; onClose: () => void }) { const { team } = useApp(); return <RenameSheet title="Rename review" name={title} save={renames(team, uuid)} onClose={onClose} />; }
export function DeleteCouncil({ uuid, ...rest }: { uuid: string; open: boolean; onClose: () => void; onDone?: () => void }) { const { team } = useApp(); return <DeleteAsk what="review" drop={drops(team, uuid)} {...rest} />; }

/** What a review says of itself in a line. The server counts every point of every member, and the page only those of the list, so no total stands here. */
const says = (r: CouncilRow) => (atWork(r) ? (r.answered ? `${r.answered} of ${r.members.length} members have judged` : "The council is starting") : r.status === "stopped" ? "Stopped before it was done" : [r.verdict && VERDICT_SAID[r.verdict], r.first].filter(Boolean).join(". "));
const settled = (r: CouncilRow) => (r.points && r.points.done > 0 ? `${r.points.done} done` : plural(r.members.length, "member"));
export const CouncilRows = ({ rows, title, action, changed }: { rows: readonly CouncilRow[]; title?: string; action?: React.ReactNode; /** For rows that aren't among the newest, which nobody asks for again. */ changed?: () => void }) => {
  const { team } = useApp();
  return <Card title={title} action={action}>{rows.map((r) => <MadeRow key={r.uuid} r={r} href={councilHref(r.uuid)} icon={COUNCIL_ICON[r.kind]} says={says(r)} side={`${settled(r)}${r.by ? ` · ${r.by}` : ""}`} what="review" rename={renames(team, r.uuid, changed)} drop={drops(team, r.uuid, changed)} />)}</Card>;
};

/** In the sidebar, in place of the projects of visitor tests. */
export function CouncilProjects({ find }: { find: string }) {
  const { data } = useCouncils(), rows = data?.reviews ?? [], all = useMemo(() => projectsOf(data?.reviews ?? []), [data]);
  return <SideList find={find} label="Projects with reviews" none="No review matches" projects={all.map((p) => ({ ...p, href: councilOf(p.host) }))} rows={rows.map((r) => ({ id: r.uuid, title: r.title, icon: COUNCIL_ICON[r.kind], href: councilHref(r.uuid) }))} here={() => false} />;
}
