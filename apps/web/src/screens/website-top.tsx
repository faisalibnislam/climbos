"use client";
// The opening of one website's page: its name, its grade, how that changed and what can be done, in as little room as it takes. The problems come right after.
import Link from "next/link";
import type { ReactNode } from "react";
import { letter } from "@climbos/engine";
import { day, plural } from "@/lib/format";
import { moved } from "@/lib/needs";
import { cx, Grade, textLink } from "@/ui/kit";
import { Favicon, Trend } from "./projects";

type Test = { uuid: string; date: number; score: number | null; pair: string | null; status?: string };
const hrefOf = (t: Test) => (t.pair ? `/app/compare/${t.pair}` : `/app/tests/${t.uuid}`);
/** The most grades the line shows. */
export const MOST = 12;

/** `graded`: the website's own graded tests, newest first. `running`: a test of it that isn't done yet. */
export function WebsiteTop({ host, graded, running, tags, actions }: { host: string; graded: Test[]; running?: Test; tags?: ReactNode; actions?: ReactNode }) {
  const scores = graded.slice(0, MOST).map((t) => t.score!).reverse(), last = graded[0], before = graded[1], change = moved({ trend: scores });
  return (
    <section aria-label={host} className="border-b border-line-2">
      <div className="mx-auto w-full max-w-[1080px] px-gutter pb-5 pt-6">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <Favicon host={host} size={40} />
          <div className="min-w-0 flex-1 basis-56"><h1 className="text-page-title [overflow-wrap:anywhere]">{host}</h1>{tags && <div className="mt-1 flex flex-wrap items-center gap-2">{tags}</div>}</div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-8 gap-y-3">
          {last ? <Link href={hrefOf(last)} aria-label={`Grade ${letter(last.score!)}, ${Math.round(last.score!)} of 100. Read the latest report`} className="group flex items-center gap-3 rounded-control">
            <Grade letter={letter(last.score!)} size={44} /><span className="leading-tight"><span className="block font-semibold tabular-nums group-hover:underline">{Math.round(last.score!)} of 100</span><span className="text-meta text-fg-2">Tested {day(last.date)}</span></span>
          </Link> : <p className="text-fg-2">No grade yet. A finished test of the website gives it one.</p>}
          {last && <div className="leading-tight"><p className={cx("font-semibold", (change ?? 0) < 0 ? "text-red" : (change ?? 0) > 0 && "text-sage")}>{change === null ? "First grade" : change === 0 ? "No change" : `${change > 0 ? "Up" : "Down"} ${plural(Math.abs(change), "point")}`}</p><p className="text-meta text-fg-2">{before ? `Since ${day(before.date)}` : "Test it again after your next change"}</p></div>}
          {scores.length > 2 && <div className="flex items-center gap-3"><Trend scores={scores} w={132} h={34} /><span className="text-meta text-fg-2">Last {scores.length} grades</span></div>}
          {running && <p role="status" className="flex items-center gap-2 @min-[768px]/page:ml-auto"><span aria-hidden className={cx("size-2 rounded-full", running.status === "queued" ? "bg-amber" : "bg-leaf")} />{running.status === "queued" ? "A test is waiting to start." : "A test is running now."} <Link href={hrefOf(running)} className={cx(textLink, "inline-flex min-h-6 items-center font-medium")}>{running.status === "queued" ? "Open it" : "Watch it"}</Link></p>}
        </div>
      </div>
    </section>
  );
}
