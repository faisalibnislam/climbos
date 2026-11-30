"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Banner, Button, LinkTabs, toast } from "@/components/ui";
import { JobProgressPanel, PendingProgress } from "@/components/progress";
import type { JobProgressInfo } from "@/lib/jobs";
import { localRpc } from "../directory/local-file";

// Shared pieces of Admin › Data in the Mac app (docs/Plan.md 10.20): the
// engine's climbos_data_* calls, a loader that shows a progress bar for any
// wait over half a second, and the live list of data jobs (stage, detail,
// percent, time left) that every tab shows.

export const dataRpc = localRpc;

export type DataRole = "owner" | "admin";

export type DataJob = {
  id: string;
  kind: string;
  title: string;
  dataset_id: string | null;
  dataset_name: string | null;
  status: "queued" | "running" | "done" | "failed";
  progress: JobProgressInfo & { result?: Record<string, unknown> };
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
};

const TABS = [
  { href: "/admin/data", label: "Overview" },
  { href: "/admin/data/imports", label: "Imports" },
  { href: "/admin/data/privacy", label: "Privacy" },
  { href: "/admin/data/backups", label: "Backups" },
  { href: "/admin/data/storage", label: "Storage" },
];

export function DataTabs() {
  const path = usePathname();
  return <LinkTabs aria-label="Data" items={TABS.map((t) => ({ ...t, active: t.href === "/admin/data" ? path === t.href : path.startsWith(t.href) }))} />;
}

// ------------------------------------------------------------ formatting

export const num = (n: number | null | undefined) => (typeof n === "number" ? n.toLocaleString("en-GB") : "-");
export function bytes(b: number | null | undefined): string {
  const n = Number(b ?? 0);
  if (!n) return "0 MB";
  if (n >= 1e12) return `${(n / 1e12).toFixed(1)} TB`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} kB`;
}
export function when(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
export function day(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}
export function duration(from: string | null | undefined, to: string | null | undefined): string {
  if (!from || !to) return "-";
  const s = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
}
export const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 1000) / 10}%` : "-");

// ------------------------------------------------------------ loading

/** Calls `name` and keeps the answer; `reload()` asks again (quietly, keeping the old answer on screen). */
export function useData<T>(name: string, args: Record<string, unknown> = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(args);
  const reload = useCallback(async () => {
    try {
      setData(await dataRpc<T>(name, JSON.parse(key) as Record<string, unknown>));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [name, key]);
  useEffect(() => {
    const t = setTimeout(() => void reload(), 0);
    return () => clearTimeout(t);
  }, [reload]);
  return { data, error, reload };
}

/** A progress bar for a load that takes longer than half a second (nothing before that, so quick loads don't flash). */
export function Loading({ stages, expectedMs = 3000 }: { stages: string[]; expectedMs?: number }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), 500);
    return () => clearTimeout(t);
  }, []);
  return show ? <PendingProgress pending stages={stages} expectedMs={expectedMs} /> : null;
}

export function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <Banner tone="bad" action={<Button variant="secondary" size="sm" onClick={retry}>Try again</Button>}>
      {message}
    </Banner>
  );
}

// ------------------------------------------------------------ jobs

const listeners = new Set<(jobs: DataJob[]) => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let fast = false;

function poll() {
  timer = null;
  if (!listeners.size) return;
  if (typeof document !== "undefined" && document.hidden) {
    timer = setTimeout(poll, 1000);
    return;
  }
  dataRpc<DataJob[]>("climbos_data_jobs")
    .then((jobs) => {
      fast = jobs.some((j) => j.status === "queued" || j.status === "running");
      listeners.forEach((l) => l(jobs));
    })
    .catch(() => {})
    .finally(() => {
      if (listeners.size && !timer) timer = setTimeout(poll, fast ? 500 : 3000);
    });
}

/** Polls the data jobs (every 0.5 s while one runs); `onFinished` runs when a job this page saw running ends. */
export function useDataJobs(onFinished?: (job: DataJob) => void) {
  const [jobs, setJobs] = useState<DataJob[]>([]);
  const seen = useRef(new Set<string>());
  const done = useRef(onFinished);
  useEffect(() => {
    done.current = onFinished;
  });
  useEffect(() => {
    const fn = (list: DataJob[]) => {
      setJobs(list);
      for (const j of list) {
        if (j.status === "queued" || j.status === "running") seen.current.add(j.id);
        else if (seen.current.delete(j.id)) {
          done.current?.(j);
          if (j.status === "done") toast(j.progress.detail ?? `${j.title}: done`, { tone: "success" });
          else toast(`${j.title} failed`, { description: j.error ?? undefined, tone: "error" });
        }
      }
    };
    listeners.add(fn);
    if (!timer) timer = setTimeout(poll, 0);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  /** Starts fast polling now (after queueing a job). */
  const kick = useCallback(() => {
    fast = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(poll, 100);
  }, []);
  return { jobs, kick };
}

/** Starts a job through `name`: the button's pending state, errors as a toast, then the live bar. */
export function useStart(kick: () => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const start = useCallback(
    async (name: string, args: Record<string, unknown> = {}, tag = name): Promise<{ job_id?: string } | null> => {
      setBusy(tag);
      try {
        const r = await dataRpc<{ job_id?: string }>(name, args);
        kick();
        return r;
      } catch (e) {
        toast("That didn't start", { description: e instanceof Error ? e.message : String(e), tone: "error" });
        return null;
      } finally {
        setBusy(null);
      }
    },
    [kick],
  );
  return { start, busy };
}

/** The running data jobs (optionally only some kinds or one dataset) as live progress panels, each with Stop. */
export function RunningJobs({ jobs, kick, filter, empty }: { jobs: DataJob[]; kick: () => void; filter?: (j: DataJob) => boolean; empty?: ReactNode }) {
  const live = jobs.filter((j) => (j.status === "queued" || j.status === "running") && (!filter || filter(j)));
  const [stopping, setStopping] = useState<string | null>(null);
  if (!live.length) return <>{empty ?? null}</>;
  return (
    <div className="flex flex-col gap-2">
      {live.map((j) => (
        <div key={j.id} className="flex flex-col gap-1.5">
          <JobProgressPanel
            compact
            title={`${j.title}${j.dataset_name ? `: ${j.dataset_name}` : ""}`}
            job={{ state: "waiting", status: j.status === "queued" ? "queued" : "running", retrying: false, progress: j.progress?.stage ? j.progress : null, startedAt: j.started_at ? Date.parse(j.started_at) : undefined }}
          />
          <div className="flex justify-end">
            <Button
              variant="ghost"
              size="sm"
              pending={stopping === j.id}
              onClick={async () => {
                setStopping(j.id);
                try {
                  await dataRpc("climbos_data_stop_job", { job_id: j.id });
                  kick();
                } catch (e) {
                  toast("Couldn't stop it", { description: e instanceof Error ? e.message : String(e), tone: "error" });
                } finally {
                  setStopping(null);
                }
              }}
            >
              Stop
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
