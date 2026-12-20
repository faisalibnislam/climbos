"use client";
// Every website test of the team. The other tabs are the pages they always were.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { letter } from "@climbos/engine";
import { useData } from "@/lib/call";
import { day } from "@/lib/format";
import { ButtonLink, Empty, Grade, Icon, Meter, Notice, PageHeader, Search, Select, Tabs, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { pairName } from "./pair";

const TABS = [{ id: "/app/tests", title: "Reports" }, { id: "/app/schedules", title: "Schedules" }, { id: "/app/visitors", title: "Test visitors" }, { id: "/app/folders", title: "Folders" }] as const;
export function TestTabs() {
  const path = usePathname(), router = useRouter();
  return <Tabs tabs={[...TABS]} value={TABS.find((t) => t.id === path)?.id ?? "/app/tests"} onChange={(t) => router.push(t)} />;
}
const STATE = { queued: "Waiting to start", running: "Running", paused: "Paused", finished: "", failed: "Didn’t finish", interrupted: "Stopped" };

export function Reports() {
  const { team } = useApp(), [find, setFind] = useState(""), [folder, setFolder] = useState("");
  const { data: runs, error } = useData("runs.list", { team, limit: 200 }, 6000), { data: folders } = useData("folders.list", { team });
  const shown = useMemo(() => {
    const q = find.trim().toLowerCase(), second = new Map((runs ?? []).filter((r) => r.pair && r.side === 1).map((r) => [r.pair, r]));
    return (runs ?? []).filter((r) => r.side === 0 && (!folder || r.folder === folder)).map((r) => ({ r, other: r.pair ? second.get(r.pair) : undefined })).filter(({ r, other }) => !q || `${r.host} ${other?.host ?? ""} ${r.headline ?? ""}`.toLowerCase().includes(q));
  }, [runs, find, folder]);
  return (
    <>
      <PageHeader title="Tests" subtitle="What simulated visitors found on your websites" tabs={<TestTabs />}><ButtonLink kind="primary" icon="plus" href="/app/tests/new">New test</ButtonLink></PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto p-gutter">
        {error ? <Notice text={error.message} /> : !runs ? <Waiting text="Loading reports" /> : !runs.length ? <Empty icon="flask" title="No tests yet" text="Simulated visitors explore your website and tell you where they got stuck."><ButtonLink kind="primary" href="/app/tests/new">Test a website</ButtonLink></Empty> : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2"><div data-find className="min-w-0 max-w-80 flex-1 basis-56"><Search value={find} onChange={setFind} placeholder="Find a report" /></div>{Boolean(folders?.length) && <Select label="Show reports in" value={folders!.some((f) => f.id === folder) ? folder : ""} options={["", ...folders!.map((f) => f.id)]} title={(id) => folders!.find((f) => f.id === id)?.name ?? "All folders"} onChange={setFolder} className="w-44" />}</div>
            {shown.length ? (
              <ul className="divide-y divide-line rounded-card border border-line-2">
                {shown.map(({ r, other }) => {
                  const busy = r.status === "running";
                  return (
                    <li key={r.uuid}><Link href={other ? `/app/compare/${r.pair}` : `/app/tests/${r.uuid}`} className="flex min-h-14 items-center gap-3 px-4 py-2 outline-offset-[-2px] hover:bg-hover">
                      {other ? <span className="grid size-8 shrink-0 place-items-center rounded-chip bg-hover text-fg-2"><Icon name="code-compare" size={14} /></span> : r.score !== null && r.status === "finished" ? <Grade letter={letter(r.score)} size={32} /> : <span className="grid size-8 shrink-0 place-items-center rounded-chip bg-hover text-fg-2"><Icon name={busy || r.status === "queued" ? "play" : r.status === "paused" ? "pause" : "circle-exclamation"} size={12} /></span>}
                      <span className="min-w-0 flex-1"><span className="block truncate font-medium">{other ? pairName(r, other) : r.host}</span><span className="block truncate text-meta text-fg-2">{busy ? `${r.done} of ${r.visitors} visitors done` : STATE[r.status] || r.headline?.replaceAll("\n", " ") || "Finished"}</span></span>
                      {busy && <Meter value={r.done} total={r.visitors} className="w-24 max-sm:hidden" />}
                      <span className="shrink-0 text-meta tabular-nums text-fg-2">{day(r.date)}</span>
                    </Link></li>
                  );
                })}
              </ul>
            ) : <p className="text-fg-2">{find ? `No report matches “${find}”.` : "Nothing in this folder yet."}</p>}
          </div>
        )}
      </div>
    </>
  );
}
