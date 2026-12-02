"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { PendingProgress } from "@/components/progress";
import { Button, ErrorText, useConfirm } from "@/components/ui";
import { Tooltip } from "@/components/ui/tooltip";
import { LiveDirectoryJob } from "./live-job";
import { localRpc } from "./local-file";

// Admin › Directory › Overview: what the Directory takes on this Mac's disk (the Mac app only), measured by the
// engine from its files (apps/mac/src/engine/directory/disk.ts), and the ways to give space back: Clean up
// leftovers and Compact, both background jobs with their bars. Each dataset row reads its share from here too.

export type DiskCategory = "people" | "search" | "companies" | "cleanup" | "rejects" | "leftovers" | "other";
export type DatasetDisk = { id: string; bytes: number; people: number; search: number; shared: number; rejects: number; leftovers: number; share: number };
export type DiskReport = {
  measured_at: string;
  ms: number;
  total: number;
  free: number | null;
  categories: Record<DiskCategory, number>;
  datasets: DatasetDisk[];
  leftovers: { kind: string; bytes: number; job_id: string | null; dataset_id: string | null }[];
  leftover_bytes: number;
  /** Backups (Admin › Data): outside the Directory's folder, so their own line and never in the total or Clean up. */
  backups?: {
    bytes: number;
    snapshots: number;
    roots: { kind: "drive" | "mac"; root: string; bytes: number }[];
    next: { kind: "drive" | "mac"; root: string; note: string | null };
    note: string | null;
  } | null;
  last_job?: { kind: string; status: string; detail: string | null; error: string | null; finished_at: string } | null;
};

/** Readable sizes: "820 KB", "12.4 MB", "3.2 GB", "1.05 TB". */
export function bytesLabel(n: number | null | undefined): string {
  const b = Math.max(0, Number(n ?? 0));
  if (b < 1000) return `${b} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = b / 1000;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export const CATEGORY_LABEL: Record<DiskCategory, string> = {
  people: "People data",
  search: "Search index",
  companies: "Companies",
  cleanup: "Clean-up data",
  rejects: "Rejected rows",
  leftovers: "Leftovers",
  other: "Working files",
};
const CATEGORY_TONE: Record<DiskCategory, string> = {
  people: "bg-leaf",
  search: "bg-blue",
  companies: "bg-amber",
  cleanup: "bg-sage",
  rejects: "bg-fg-3",
  leftovers: "bg-red",
  other: "bg-line-3",
};

type DiskState = { disk: DiskReport | null; loading: boolean; error: string | null; reload: (refresh?: boolean) => Promise<void> };
const DiskContext = createContext<DiskState>({ disk: null, loading: false, error: null, reload: async () => {} });

export const useDirectoryDisk = () => useContext(DiskContext);

/** Measures once when the page opens (the engine keeps a recent measurement), and again on reload(). */
export function DiskProvider({ local, children }: { local: boolean; children: ReactNode }) {
  const [disk, setDisk] = useState<DiskReport | null>(null);
  const [loading, setLoading] = useState(local);
  const [error, setError] = useState<string | null>(null);
  const measure = useCallback(
    (refresh: boolean) =>
      localRpc<DiskReport>("climbos_directory_disk", refresh ? { refresh: true } : {})
        .then((r) => {
          setDisk(r);
          setError(null);
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : "The Directory's disk space couldn't be measured."))
        .finally(() => setLoading(false)),
    [],
  );
  const reload = useCallback(
    async (refresh = false) => {
      if (!local) return;
      setLoading(true);
      await measure(refresh);
    },
    [local, measure],
  );
  useEffect(() => {
    if (local) void measure(false);
  }, [local, measure]);
  return <DiskContext.Provider value={{ disk, loading, error, reload }}>{children}</DiskContext.Provider>;
}

const ago = (iso: string) => {
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

/** "Directory: 18.4 GB on disk · 312 GB free", the split as a bar and a legend, Clean up leftovers and Compact. */
export function DiskCard({ canManage }: { canManage: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();
  const { disk, loading, error, reload } = useDirectoryDisk();
  const [job, setJob] = useState<{ id: string; kind: "clean" | "compact" } | null>(null);
  const [busy, setBusy] = useState<"clean" | "compact" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const start = async (kind: "clean" | "compact") => {
    if (!disk) return;
    const ok = await confirm(
      kind === "clean"
        ? {
            title: `Clean up ${bytesLabel(disk.leftover_bytes)} of leftovers?`,
            body: "Staging files of imports that finished, failed or were stopped, and work files a crash left. A running import's files stay. A failed import starts over if it's tried again.",
            confirmLabel: "Clean up",
            destructive: true,
          }
        : {
            title: "Compact the Directory?",
            body: `Rewrites the people data (${bytesLabel(disk.categories.people)}) into fresh files, giving back space that deletes, erasures and merges left. It runs in the background on this Mac and can take a while for a large directory; it needs free space for one more copy of the people data while it runs.`,
            confirmLabel: "Compact",
          },
    );
    if (!ok) return;
    setBusy(kind);
    setProblem(null);
    setNote(null);
    try {
      const r = await localRpc<{ job_id: string }>(kind === "clean" ? "climbos_data_clear_temp" : "climbos_data_compact");
      setJob({ id: r.job_id, kind });
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "That didn't start.");
    } finally {
      setBusy(null);
    }
  };

  if (error && !disk) return <ErrorText>{error}</ErrorText>;
  if (!disk) {
    return loading ? (
      <section className="rounded-card border border-line bg-surface p-4" aria-label="Disk space">
        <PendingProgress pending title="Measuring the Directory on this Mac" stages={["Adding up its files", "Splitting shared space between datasets"]} expectedMs={1500} />
      </section>
    ) : null;
  }
  const cats = (Object.keys(CATEGORY_LABEL) as DiskCategory[]).filter((k) => disk.categories[k] > 0);
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-card border border-line bg-surface p-4" aria-labelledby="directory-disk">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
          <h2 id="directory-disk" className="text-section-title tnum">
            Directory: {bytesLabel(disk.total)} on disk{disk.free !== null ? ` · ${bytesLabel(disk.free)} free` : ""}
          </h2>
          <p className="truncate text-meta text-fg-2">
            Measured from its files {ago(disk.measured_at)}
            {loading ? " · measuring again…" : ""}
          </p>
        </div>
        {canManage ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" disabled={!disk.leftover_bytes || !!job} pending={busy === "clean"} onClick={() => void start("clean")}>
              {disk.leftover_bytes ? `Clean up leftovers · ${bytesLabel(disk.leftover_bytes)}` : "No leftovers"}
            </Button>
            <Button size="sm" variant="secondary" disabled={!disk.categories.people || !!job} pending={busy === "compact"} onClick={() => void start("compact")}>
              Compact…
            </Button>
          </div>
        ) : null}
      </div>
      {disk.total > 0 ? (
        <div className="flex h-2 w-full overflow-hidden rounded-full bg-hover" role="img" aria-label={cats.map((k) => `${CATEGORY_LABEL[k]} ${bytesLabel(disk.categories[k])}`).join(", ")}>
          {cats.map((k) => (
            <span key={k} className={`h-full ${CATEGORY_TONE[k]}`} style={{ width: `${(disk.categories[k] / disk.total) * 100}%` }} />
          ))}
        </div>
      ) : null}
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-meta">
        {cats.map((k) => (
          <li key={k} className="flex min-w-0 items-center gap-1.5">
            <span className={`size-2 shrink-0 rounded-full ${CATEGORY_TONE[k]}`} aria-hidden="true" />
            <span className="text-fg-2">{CATEGORY_LABEL[k]}</span>
            <span className="tnum font-medium text-fg">{bytesLabel(disk.categories[k])}</span>
          </li>
        ))}
      </ul>
      <BackupsLine backups={disk.backups ?? null} />
      {job ? (
        <LiveDirectoryJob
          id={job.id}
          title={job.kind === "clean" ? "Cleaning up leftovers" : "Compacting the Directory"}
          initial={{ stage: "Waiting to start" }}
          stages={job.kind === "clean" ? ["Clearing leftovers"] : ["Compacting"]}
          onEnd={(row) => {
            setJob(null);
            if (row?.status === "failed") setProblem(row.error ?? "The job failed.");
            else setNote(typeof row?.progress?.detail === "string" ? row.progress.detail : "Done.");
            void reload(true);
            router.refresh();
          }}
        />
      ) : null}
      <ErrorText>{problem}</ErrorText>
      {note ? (
        <p role="status" className="text-meta text-sage">
          {note}
        </p>
      ) : !job && disk.last_job ? (
        // Says how the last Clean up or Compact went, also after the page reloads.
        <p role="status" className={`text-meta ${disk.last_job.status === "failed" ? "text-red" : "text-sage"}`}>
          {disk.last_job.kind === "data_compact" ? "Compacted" : "Cleaned up"} {ago(disk.last_job.finished_at)}: {disk.last_job.status === "failed" ? (disk.last_job.error ?? "it failed.") : (disk.last_job.detail ?? "done.")}
        </p>
      ) : null}
    </section>
  );
}

/** "Backups 4.2 GB · 7 kept on the working space drive (/Volumes/…/climbos-backups)", with why they aren't above. */
export function BackupsLine({ backups }: { backups: NonNullable<DiskReport["backups"]> | null }) {
  if (!backups || (!backups.snapshots && !backups.note && !backups.next.note)) return null;
  const where = backups.roots.map((r) => (r.kind === "drive" ? `the working space drive (${r.root})` : "this Mac")).join(" and ");
  const note = backups.note ?? backups.next.note;
  return (
    <div className="flex min-w-0 flex-col gap-0.5 border-t border-line pt-3 text-meta" aria-label="Backups">
      <p className="flex min-w-0 items-center gap-1.5">
        <span className="size-2 shrink-0 rounded-full bg-fg-3" aria-hidden="true" />
        <span className="text-fg-2">Backups</span>
        <span className="tnum font-medium text-fg">{bytesLabel(backups.bytes)}</span>
        <span className="truncate text-fg-2">{backups.snapshots ? ` · ${backups.snapshots} kept on ${where}` : " · none yet"}</span>
      </p>
      <p className="truncate text-fg-3">Not in the total above. Clean up never removes a kept backup; Admin › Data › Backups keeps the last few.</p>
      {note ? <p className="text-amber">{note}</p> : null}
    </div>
  );
}

/** A dataset's size in its row's meta line. */
export function DatasetSize({ id }: { id: string }) {
  const { disk } = useDirectoryDisk();
  const d = disk?.datasets.find((x) => x.id === id);
  if (!d) return null;
  return (
    <>
      {" · "}
      <Tooltip content="Its own files plus its share of what datasets share" className="inline-flex">
        <span className="tnum">{bytesLabel(d.bytes)} on disk</span>
      </Tooltip>
    </>
  );
}

/** A dataset's breakdown, for its Details. */
export function datasetDiskLines(d: DatasetDisk | undefined): { label: string; value: string }[] {
  if (!d) return [];
  return [
    { label: "On disk", value: bytesLabel(d.bytes) },
    { label: "People data", value: bytesLabel(d.people) },
    { label: "Search index share", value: bytesLabel(d.search) },
    { label: "Companies and clean-up share", value: bytesLabel(d.shared) },
    ...(d.rejects ? [{ label: "Rejected rows file", value: bytesLabel(d.rejects) }] : []),
    ...(d.leftovers ? [{ label: "Leftover import files", value: bytesLabel(d.leftovers) }] : []),
  ];
}
