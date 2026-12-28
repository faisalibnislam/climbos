"use client";
// Marketing critics: a review as a row, what can be done with it, and the projects that have reviews. Used by the tool's pages and by the sidebar.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { plural, when } from "@/lib/format";
import { useBelonging } from "@/lib/where";
import { Button, Card, Confirm, cx, Field, Icon, IconButton, Menu, Notice, Sheet, Tag, type IconName } from "@/ui/kit";
import { spends, useApp } from "./app";

export type ReviewLine = Answer<"reviews.list">["reviews"][number];
export const KIND_ICON: Record<ReviewLine["kind"], IconName> = { page: "globe", text: "file-lines", question: "circle-question" };
export const reviewHref = (uuid: string) => `/app/critics/reviews/${uuid}`, reviewsHref = (host: string) => `/app/critics/projects/${encodeURIComponent(host)}`;
export const atWork = (r: Pick<ReviewLine, "status">) => r.status === "new" || r.status === "working";
/** The team's reviews, asked for often while one is at work. */
export const useReviews = () => { const { team } = useApp(); return useData("reviews.list", { team }, (d) => (d?.reviews.some(atWork) ? 3000 : 30_000)); };

/** Renames a review. */
export function RenameReview({ uuid, title, onClose }: { uuid: string; title: string; onClose: () => void }) {
  const { team } = useApp(), [name, setName] = useState(title), { busy, error, act } = useAct(), same = !name.trim() || name.trim() === title;
  return (
    <Sheet open title="Rename review" onClose={onClose} onSubmit={() => { if (!same) void act(async () => { await call("reviews.rename", { team, uuid, title: name.trim() }); refresh("reviews.list", "reviews.get"); onClose(); }); }} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || same}>{busy ? "Saving…" : "Save"}</Button></>}>
      <Field focus label="Name" maxLength={120} value={name} onChange={setName} />
      {error && <div className="pt-3"><Notice text={error} /></div>}
    </Sheet>
  );
}
export function DeleteReview({ uuid, open, onClose, onDone }: { uuid: string; open: boolean; onClose: () => void; onDone?: () => void }) {
  const { team } = useApp(), { busy, error, act } = useAct();
  return <Confirm open={open} title="Delete this review?" text="It goes away for the whole team, and its link stops working. It can’t be brought back." busy={busy && "Deleting the review"} error={error} actions={[{ title: "Delete", danger: true, stays: true, onClick: () => void act(async () => { await call("reviews.remove", { team, uuid }); refresh("reviews.list"); onClose(); onDone?.(); }) }]} onClose={onClose} />;
}
function ReviewRow({ r }: { r: ReviewLine }) {
  const { role } = useApp(), [sheet, setSheet] = useState<"rename" | "delete" | null>(null), works = atWork(r);
  const says = works ? (r.answered ? `${r.answered} of ${r.seats.length} critics have answered` : "The critics are starting") : r.status === "stopped" ? "Stopped before it was done" : r.first;
  return (
    <div className="flex items-center gap-1 pr-2 hover:bg-surface-2">
      <Link href={reviewHref(r.uuid)} className="flex min-h-15 min-w-0 flex-1 items-center gap-3 px-4 py-2.5 outline-offset-[-2px]">
        <span className="grid size-8 shrink-0 place-items-center rounded-control bg-surface-2 text-fg-2"><Icon name={KIND_ICON[r.kind]} size={14} /></span>
        <span className="min-w-0 flex-1"><span className="block truncate font-medium">{r.title}</span><span className={cx("block truncate", r.status === "stopped" ? "text-amber" : "text-fg-2")}>{says}</span></span>
        <span className="shrink-0 text-right text-meta text-fg-2 @max-[640px]/page:hidden"><span className="block">{when(r.createdAt)}</span><span className="block">{plural(r.seats.length, "critic")}{r.by ? ` · ${r.by}` : ""}</span></span>
        {works && <Tag text="Working" />}
      </Link>
      {spends(role) && <Menu trigger={<IconButton name="ellipsis" kind="ghost" title={`More for ${r.title}`} />} items={[{ title: "Rename…", icon: "pen", onClick: () => setSheet("rename") }, ...(r.mayDelete ? [{ title: "Delete…", icon: "trash" as IconName, danger: true, onClick: () => setSheet("delete") }] : [])]} />}
      {sheet === "rename" && <RenameReview uuid={r.uuid} title={r.title} onClose={() => setSheet(null)} />}
      <DeleteReview uuid={r.uuid} open={sheet === "delete"} onClose={() => setSheet(null)} />
    </div>
  );
}
export const ReviewRows = ({ rows, title, action }: { rows: ReviewLine[]; title?: string; action?: React.ReactNode }) => <Card title={title} action={action}>{rows.map((r) => <ReviewRow key={r.uuid} r={r} />)}</Card>;

/** Projects that have reviews, the newest review's first, and then those with only a business brief. */
export const projectsIn = (rows: readonly ReviewLine[], briefed: readonly { host: string; name: string }[] = []) => {
  const all = [...Map.groupBy(rows.filter((r) => r.host !== null), (r) => r.host!)].map(([host, its]) => ({ host, name: its[0]!.project ?? host, count: its.length }));
  return [...all, ...briefed.filter((b) => !all.some((p) => p.host === b.host)).map((b) => ({ ...b, count: 0 }))];
};
/** In the sidebar, in place of the projects of visitor tests. */
export function ReviewProjects({ find }: { find: string }) {
  const { team } = useApp(), { data } = useReviews(), { data: briefed } = useData("briefs.list", { team }, 60_000), path = usePathname(), belongs = useBelonging(), router = useRouter(), q = find.trim().toLowerCase(), all = useMemo(() => projectsIn(data?.reviews ?? [], briefed), [data, briefed]), shown = all.filter((p) => !q || p.name.toLowerCase().includes(q));
  const reviews = q ? (data?.reviews ?? []).filter((r) => r.title.toLowerCase().includes(q)).slice(0, 8) : [];
  return (
    <div className="flex min-h-0 flex-1 flex-col [@media(max-height:600px)]:min-h-52 [@media(max-height:600px)]:shrink-0">
      {all.length > 0 && <p className="flex h-8 items-center gap-2.5 px-2.5 text-ui text-fg-2"><Icon name="globe" size={14} /><span className="flex-1">Projects</span><span className="text-caption tabular-nums">{all.length}</span></p>}
      <ul className="min-h-0 flex-1 overflow-y-auto" aria-label="Projects with reviews">
        {shown.map((p) => { const on = path === reviewsHref(p.host) || belongs === p.host; return <li key={p.host}><Link href={reviewsHref(p.host)} aria-current={on ? "page" : undefined} className={cx("flex min-h-9 items-center gap-2.5 rounded-control px-2.5 py-1.5", on ? "bg-press font-medium" : "hover:bg-hover")}><Icon name={p.host === p.name ? "globe" : "folder"} size={13} className="text-fg-2" /><span className="min-w-0 flex-1 truncate">{p.name}</span><span className="text-caption font-normal tabular-nums text-fg-2">{p.count || ""}</span></Link></li>; })}
        {reviews.map((r) => <li key={r.uuid}><button type="button" onClick={() => router.push(reviewHref(r.uuid))} className="flex min-h-9 w-full items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left hover:bg-hover"><Icon name={KIND_ICON[r.kind]} size={13} className="text-fg-2" /><span className="min-w-0 flex-1 truncate">{r.title}</span></button></li>)}
        {q && !shown.length && !reviews.length && <li className="px-2.5 py-2 text-meta text-fg-2">No review matches</li>}
      </ul>
    </div>
  );
}
