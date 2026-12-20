"use client";
// Long work of the team, in the sidebar, wherever they are. Says so when it ends.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { useData, type Answer } from "@/lib/call";
import { when } from "@/lib/format";
import { cx, Icon, Popover } from "@/ui/kit";
import { Job } from "@/ui/progress";
import { toast } from "@/ui/toast";
import { useApp } from "./app";

type J = Answer<"home.jobs">["running"][number];
const place = (j: J) => ({ import: `/app/import/${j.id}`, duplicates: `/app/duplicates?kind=${j.id}`, test: `/app/tests/${j.id}`, emails: `/app/email/lists/${j.id}`, campaign: `/app/campaigns/${j.id}`, count: "/app/reports" })[j.kind], keyOf = (j: J) => `${j.kind}:${j.id}`;

export function JobsRow() {
  const { team } = useApp(), path = usePathname(), router = useRouter(), busy = useRef(false), { data } = useData("home.jobs", { team }, busy.current ? 4000 : 20_000), seen = useRef<Map<string, J>>(new Map()), running = data?.running ?? [], finished = data?.finished ?? [];
  useEffect(() => {
    if (!data) return;
    busy.current = data.running.length > 0;
    const now = new Map(data.running.map((j) => [keyOf(j), j]));
    for (const [k] of seen.current) if (!now.has(k)) { const f = data.finished.find((j) => keyOf(j) === k); if (f && !place(f).startsWith(path)) toast({ text: `${f.text}.`, action: { title: "Open", onClick: () => router.push(place(f)) } }); }
    seen.current = now;
  }, [data, path, router]);
  if (!running.length) return null;
  const first = running[0]!, part = first.total ? Math.min(1, first.done / first.total) : null;
  return (
    <Popover label="Work in progress" width={360} trigger={<button type="button" className="flex h-8 shrink-0 items-center gap-2.5 rounded-control px-2.5 text-left text-fg-2 hover:bg-hover hover:text-fg">
      <svg aria-hidden viewBox="0 0 16 16" className={cx("size-3.5 shrink-0 -rotate-90", part === null && "animate-spin")}><circle cx="8" cy="8" r="6.5" fill="none" stroke="var(--press)" strokeWidth="3" /><circle cx="8" cy="8" r="6.5" fill="none" stroke="var(--leaf)" strokeWidth="3" pathLength="1" strokeDasharray={`${part ?? 0.3} 1`} /></svg>
      <span className="min-w-0 flex-1 truncate">{first.text}</span><span className="text-caption tabular-nums">{running.length > 1 ? `+${running.length - 1}` : part === null ? "" : `${Math.floor(part * 100)}%`}</span></button>}>
      {(close) => <div className="flex flex-col gap-4">{running.map((j) => <Link key={keyOf(j)} href={place(j)} onClick={close} className="rounded-control p-1 hover:bg-hover"><Job text={j.text} done={j.done} total={j.total} slow={j.problem ?? undefined} /></Link>)}
        {finished.length > 0 && <div className="flex flex-col gap-1 border-t border-line pt-3"><p className="px-1 text-caption text-fg-3">In the last hour</p>{finished.map((j) => <Link key={keyOf(j)} href={place(j)} onClick={close} className="flex items-center gap-2 rounded-control p-1 hover:bg-hover" title={when(j.at)}><Icon name={j.problem ? "triangle-exclamation" : "check"} size={12} className={j.problem ? "text-amber" : "text-sage"} /><span className="min-w-0 flex-1 truncate">{j.text}</span></Link>)}</div>}</div>}
    </Popover>
  );
}
