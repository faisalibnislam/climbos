"use client";
// The opening of one website's page: its name, its grade, how that changed and what can be done, in as little room as it takes. The problems come right after.
import Link from "next/link";
import type { ReactNode } from "react";
import { letter } from "@climbos/engine";
import { day } from "@/lib/format";
import { isNews } from "@climbos/cloud/same";
import { fell, moveWords } from "@/lib/needs";
import { cx, Grade, PADDED_FRAME, textLink } from "@/ui/kit";
import { calledReport, gradeOf, type OtherReport } from "./latest-report";
import { Favicon, Trend } from "./projects";
import { useCalled } from "@/lib/use-called";
import { isNamed } from "@climbos/cloud/named";

type Test = { uuid: string; date: number; score: number | null; pair: string | null; status?: string };
const hrefOf = (t: Test) => (t.pair ? `/app/compare/${t.pair}` : `/app/tests/${t.uuid}`);
/** The most grades the line shows. */
export const MOST = 12;

/** `graded`: the website's own graded tests, newest first. `move`: how its grade moved. `report`: its newest report, when that isn't of the website. `running`: a test of it that isn't done yet. */
export function WebsiteTop({ host, about, graded, move, report, elsewhere, running, tags, actions }: { host: string; /** The type of its tests, when none is of the website. */ about?: string | null; /** Its newest test isn't of the website. */ elsewhere?: boolean; graded: Test[]; move: { by: number; since: number } | null; report: OtherReport | null; running?: Test; tags?: ReactNode; actions?: ReactNode }) {
  const name = useCalled()(host);
  const scores = graded.slice(0, MOST).map((t) => t.score!).reverse(), last = graded[0];
  return (
    <section aria-label={name} className="border-b border-line-2">
      <div className={cx("mx-auto w-full pb-5 pt-6", PADDED_FRAME)}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <Favicon host={host} about={about} size={40} />
          <div className="min-w-0 flex-1 basis-56"><h1 className="text-page-title [overflow-wrap:anywhere]">{name}</h1>{tags && <div className="mt-1 flex flex-wrap items-center gap-2">{tags}</div>}</div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-8 gap-y-3">
          {last ? <Link href={hrefOf(last)} className="group flex items-center gap-3 rounded-control">
            <span aria-hidden className="contents"><Grade letter={letter(last.score!)} size={44} /></span><span className="leading-tight"><span className="block font-semibold tabular-nums group-hover:underline"><span className="sr-only">Grade {letter(last.score!)}, </span>{Math.round(last.score!)} of 100</span><span className="text-meta text-fg-2">Tested {day(last.date)}</span></span><span className="sr-only">Read the latest report</span>
          </Link> : report ? <Link href={`/app/tests/${report.uuid}`} className="group flex items-center gap-3 rounded-control">
            {report.score !== null && <Grade letter={letter(report.score)} size={44} />}<span className="leading-tight"><span className="block font-semibold tabular-nums group-hover:underline">{gradeOf(report)}</span><span className="text-meta text-fg-2">{calledReport(report)}, tested {day(report.date)}</span></span>
          </Link> : <p className="text-fg-2">{isNamed(host) ? "Each test here has a grade of its own." : elsewhere ? "A finished test of the website gives it a grade." : "No grade yet. A finished test of the website gives it one."}</p>}
          {last && <div className="leading-tight"><p className={cx("font-semibold", fell(move) ? "text-red" : isNews(move) && "text-sage")}>{moveWords(move)}</p><p className="text-meta text-fg-2">{move ? `Since ${day(move.since)}` : graded.length < 2 ? "Test it again after your next change" : "No earlier full test by the same people"}</p></div>}
          {scores.length > 2 && <div className="flex items-center gap-3"><Trend scores={scores} w={132} h={34} /><span className="text-meta text-fg-2">Last {scores.length} grades</span></div>}
          {running && <p role="status" className="flex items-center gap-2 @min-[768px]/page:ml-auto"><span aria-hidden className={cx("size-2 rounded-full", running.status === "queued" ? "bg-amber" : "bg-leaf")} />{running.status === "queued" ? "A test is waiting to start." : "A test is running now."} <Link href={hrefOf(running)} className={cx(textLink, "inline-flex min-h-6 items-center font-medium")}>{running.status === "queued" ? "Open it" : "Watch it"}</Link></p>}
        </div>
      </div>
    </section>
  );
}
