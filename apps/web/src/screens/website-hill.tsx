"use client";
// The opening of one website's page: a terrace for each of its last grades, as high as the grade. With fewer than two there is no climb to draw, so it says where things stand.
import Link from "next/link";
import type { ReactNode } from "react";
import { letter } from "@climbos/engine";
import { usePhone } from "@/lib/phone";
import { climbOf, climbWords, gradeTops, ON_HILL, ON_PHONE, shortDay, terraceName } from "@/lib/website-hill";
import { day } from "@/lib/format";
import { cx, Grade } from "@/ui/kit";
import { HillScene, HillText, HillTitle, Stand } from "@/ui/hill";
import { Favicon } from "./projects";

type Test = { uuid: string; date: number; score: number | null; pair: string | null; status?: string };
const hrefOf = (t: Test) => (t.pair ? `/app/compare/${t.pair}` : `/app/tests/${t.uuid}`);
const INK: Record<string, string> = { A: "#4c7a22", B: "#4c7a22", C: "#9a4a0c", D: "#9a4a0c", F: "#a12f4b" };

/** A long title is set smaller, so it takes two lines and never reaches the terraces. */
export const isLong = (host: string, title: string) => host.length > 20 || title.length > 48;

/** `graded`: the website's own graded tests, newest first. `running`: a test of it that isn't done yet. */
export function WebsiteHill({ host, graded, running, tags, actions }: { host: string; graded: Test[]; running?: Test; tags?: ReactNode; actions?: ReactNode }) {
  const phone = usePhone(), shown = climbOf(graded, phone ? ON_PHONE : ON_HILL), last = shown.at(-1), words = climbWords(host, shown, graded.length), title = <span className={cx("block [overflow-wrap:anywhere]", isLong(host, words) && "text-[27px] leading-[1.12] @min-[768px]/page:text-[34px]")}>{words}</span>;
  const now = running && <> {running.status === "queued" ? "A test is waiting to start." : "A test is running now."} <Link href={hrefOf(running)} className="font-medium underline underline-offset-2">{running.status === "queued" ? "Open it" : "Watch it"}</Link></>;
  const says = <>{tags && <div className="mb-2 flex flex-wrap items-center gap-2">{tags}</div>}<HillTitle>{title}</HillTitle></>;
  if (shown.length < 2) return (
    <section aria-label={host} className="border-b border-line-2 bg-lime-soft/50">
      <div className="mx-auto flex w-full max-w-[1080px] items-start gap-5 px-gutter py-8 @min-[768px]/page:py-10">
        <span className="pt-1 @max-[768px]/page:hidden">{last ? <Grade letter={letter(last.score)} size={64} /> : <Favicon host={host} size={64} />}</span>
        <div className="min-w-0 flex-1">{says}
          <HillText>{last ? <>{letter(last.score)}, {Math.round(last.score)} of 100, on {day(last.date)}. <Link href={hrefOf(last)} className="font-medium underline underline-offset-2">Read the report</Link>. Test it again after your next change to see whether it climbs.</> : "No grade yet. A finished test of the website gives it one, and every test after that adds a step to its hill."}{now}</HillText>
          {actions && <div className="mt-5 flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      </div>
    </section>
  );
  const tops = gradeTops(shown.map((t) => t.score), phone), n = shown.length;
  return (
    <HillScene tall={Boolean(tags || running)} label={`The last ${n} grades of ${host}`} tops={tops} words={<>{says}<HillText>Each step is one test, and its height is the grade.{now}</HillText>{actions && <div className="mt-4 flex flex-wrap items-center gap-2">{actions}</div>}</>}>
      <Stand tops={tops} n={n - 1} className="pointer-events-none"><span aria-hidden className="flex flex-col items-center gap-1 rounded-control bg-white p-1.5 text-[#171f13] shadow-[0_8px_22px_rgb(23_31_19/0.18)]"><Favicon host={host} size={phone ? 22 : 30} /><span className="text-caption font-medium">Latest</span></span></Stand>
      <ol>
        {shown.map((t, i) => { const l = letter(t.score); return (
          <li key={t.uuid} className="absolute flex justify-center px-1" style={{ left: `${(i / n) * 100}%`, width: `${100 / n}%`, top: `calc(${tops[i]! * 100}% + 10px)` }}>
            <Link href={hrefOf(t)} aria-label={terraceName(t, l, i === n - 1)} className={cx("flex min-h-11 w-full max-w-28 flex-col items-center justify-center rounded-control bg-white px-1 py-1 text-[#171f13] hover:-translate-y-0.5", i === n - 1 ? "shadow-[0_0_0_2px_#171f13]" : "shadow-xs")}>
              <span className="flex items-baseline gap-1.5 text-[15px] font-semibold leading-5 tabular-nums"><span style={{ color: INK[l] }}>{l}</span>{Math.round(t.score)}</span>
              <span className="whitespace-nowrap text-caption text-[#5a6054]">{shortDay(t.date)}</span>
            </Link>
          </li>
        ); })}
      </ol>
    </HillScene>
  );
}
