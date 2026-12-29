"use client";
// Marketing critics: a review as a row, what can be done with it, and the projects that have reviews. Used by the tool's pages and by the sidebar.
import { usePathname } from "next/navigation";
import { useMemo } from "react";
import { call, refresh, useData, type Answer } from "@/lib/call";
import { plural } from "@/lib/format";
import { useMac } from "@/lib/mac";
import { Card, type IconName } from "@/ui/kit";
import { type App, useApp } from "./app";
import { atWork, DeleteAsk, MadeRow, projectsOf, RenameSheet, SideList } from "./made-rows";

export type ReviewLine = Answer<"reviews.list">["reviews"][number];
export const KIND_ICON: Record<ReviewLine["kind"], IconName> = { page: "globe", text: "file-lines", picture: "image", question: "circle-question" };
export const reviewHref = (uuid: string) => `/app/critics/reviews/${uuid}`, reviewsHref = (host: string) => `/app/critics/projects/${encodeURIComponent(host)}`;
/** The team's reviews, asked for often while one is at work. */
export const useReviews = () => { const { team } = useApp(); return useData("reviews.list", { team }, (d) => (d?.reviews.some((r) => atWork(r) && !r.chat) ? 3000 : d?.reviews.some(atWork) ? 10_000 : 30_000)); };

const renames = (team: App["team"], uuid: string) => async (title: string) => { await call("reviews.rename", { team, uuid, title }); refresh("reviews.list", "reviews.get"); };
const drops = (team: App["team"], uuid: string) => async () => { await call("reviews.remove", { team, uuid }); refresh("reviews.list", "reviews.todo"); };
/** Renames a review. */
export function RenameReview({ uuid, title, onClose }: { uuid: string; title: string; onClose: () => void }) { const { team } = useApp(); return <RenameSheet title="Rename review" name={title} save={renames(team, uuid)} onClose={onClose} />; }
export function DeleteReview({ uuid, ...rest }: { uuid: string; open: boolean; onClose: () => void; onDone?: () => void }) { const { team } = useApp(); return <DeleteAsk what="review" drop={drops(team, uuid)} {...rest} />; }
function ReviewRow({ r }: { r: ReviewLine }) {
  const { team } = useApp(), mac = useMac(), says = atWork(r) ? (r.chat ? `${mac ? `Waiting for ${r.chat}` : "Not done yet"}${r.answered ? `, ${r.answered} of ${r.seats.length} critics have answered` : ""}` : r.answered ? `${r.answered} of ${r.seats.length} critics have answered` : "The critics are starting") : r.status === "stopped" ? "Stopped before it was done" : r.first;
  return <MadeRow r={r} href={reviewHref(r.uuid)} icon={KIND_ICON[r.kind]} says={says} side={`${r.points && r.points.of > 0 && r.points.done + r.points.later + r.points.no > 0 ? `${r.points.done} of ${r.points.of} done` : plural(r.seats.length, "critic")}${r.by ? ` · ${r.by}` : ""}`} what="review" rename={renames(team, r.uuid)} drop={drops(team, r.uuid)} />;
}
export const ReviewRows = ({ rows, title, action }: { rows: ReviewLine[]; title?: string; action?: React.ReactNode }) => <Card title={title} action={action}>{rows.map((r) => <ReviewRow key={r.uuid} r={r} />)}</Card>;

/** Projects that have reviews, the newest review's first, and then those with only a business brief. */
export const projectsIn = (rows: readonly ReviewLine[], briefed: readonly { host: string; name: string }[] = []) => { const all = projectsOf(rows); return [...all, ...briefed.filter((b) => !all.some((p) => p.host === b.host)).map((b) => ({ ...b, count: 0 }))]; };
/** In the sidebar, in place of the projects of visitor tests. */
export function ReviewProjects({ find }: { find: string }) {
  const { team } = useApp(), { data } = useReviews(), { data: briefed } = useData("briefs.list", { team }, 60_000), path = usePathname(), all = useMemo(() => projectsIn(data?.reviews ?? [], briefed), [data, briefed]);
  return <SideList find={find} label="Projects with reviews" none="No review matches" projects={all.map((p) => ({ ...p, href: reviewsHref(p.host) }))} rows={(data?.reviews ?? []).map((r) => ({ id: r.uuid, title: r.title, icon: KIND_ICON[r.kind], href: reviewHref(r.uuid) }))} here={(href) => href === path} />;
}
