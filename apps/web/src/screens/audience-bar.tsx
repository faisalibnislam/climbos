"use client";
import Link from "next/link";
import { colorOf } from "@/lib/audience-colors";
import { useData } from "@/lib/call";
import { cx, FRAME, Icon } from "@/ui/kit";
import { useApp } from "./app";

/** All audiences, then each audience's own report. Shown on the combined report and on every audience's report. */
export function AudienceBar({ study, current }: { study: string; current: string | null }) {
  const { team } = useApp(), { data } = useData("studies.get", { team, uuid: study });
  const chip = (on: boolean) => cx("flex h-7 shrink-0 items-center gap-1.5 rounded-control px-2.5 text-ui", on ? "bg-press font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg");
  return (
    <nav aria-label="Audiences" className="shrink-0 border-b border-line-2 px-gutter">
      <div className={cx("mx-auto flex min-h-11 items-center gap-1 overflow-x-auto py-2", FRAME)}>
        <Link href={`/app/studies/${study}`} aria-current={current === null ? "page" : undefined} className={chip(current === null)}><Icon name="users" size={12} />All audiences</Link>
        {data?.audiences.map((a, n) => a.test
          ? <Link key={a.run} href={`/app/tests/${a.run}`} aria-current={current === a.run ? "page" : undefined} className={chip(current === a.run)}><span aria-hidden className="size-2 rounded-full" style={{ background: colorOf(n) }} />{a.name}</Link>
          : <span key={a.run} className={cx(chip(false), "cursor-default text-fg-2 hover:bg-transparent")}><span aria-hidden className="size-2 rounded-full opacity-50" style={{ background: colorOf(n) }} />{a.name} (deleted)</span>)}
      </div>
    </nav>
  );
}
