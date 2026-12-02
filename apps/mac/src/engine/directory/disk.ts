import { existsSync, readdirSync, statfsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { backupUse, type BackupUse } from "../data/backup-files";
import { rows } from "./duck";
import type { DirectoryModel } from "./merged";
import { dirBytes, type DirectoryStore } from "./store";
import { WorkingSpace } from "./working-space";

// Admin › Directory's disk space (owner's decisions 2026-12-02): what the Directory takes on this Mac, measured
// from its files (never estimated), split into people data, search index, companies, clean-up data, rejected rows
// and leftovers; each dataset's share, with people in several datasets split between them so the datasets add up
// to the total; and the leftovers that are safe to delete (never a running job's files).
//
// The folder (store.root):
//   people/v<N>/, delta/, source/ds=<id>/, manifest.json   people data (merged people, their deltas, source rows)
//   search/, index/, rebuild-dirty/, rebuild-state.json     search index (search table, keyword index, key indexes)
//   companies/                                              merged companies
//   aiclean/                                                AI clean-up data
//   rejects/<dataset>.csv                                   rejected rows, one file per import
//   imports/<job>/                                          an import's staging files
//   tmp/p<gen>-<pid>/, tmp/*                                DuckDB's spill folder, rebuild and matching work files
//
// Backups (data/backups.ts) live outside this folder, on the working space drive (<working space>/climbos-backups) or
// in <data>/backups: they're their own line (`backups`), never in the total or the leftovers, and Clean up never
// touches them.

export type DiskCategory = "people" | "search" | "companies" | "cleanup" | "rejects" | "leftovers" | "other";

export type LeftoverKind = "import" | "spill" | "work" | "version" | "restore";

export type Leftover = { path: string; kind: LeftoverKind; bytes: number; job_id: string | null; dataset_id: string | null };

export type JobInfo = { id: string; kind: string; dataset_id: string | null; status: string };

export type DatasetDisk = {
  id: string;
  /** Everything this dataset accounts for: the sum over datasets is the Directory's total. */
  bytes: number;
  /** Its share of the merged people (people in several datasets split between them) plus its own source rows. */
  people: number;
  /** Its share of the search table and indexes. */
  search: number;
  /** Its share of the rest: companies, clean-up data, and files no dataset owns. */
  shared: number;
  rejects: number;
  leftovers: number;
  /** Its share of the shared space, 0–1. */
  share: number;
};

export type DiskReport = {
  measured_at: string;
  /** How long measuring took. */
  ms: number;
  total: number;
  free: number | null;
  categories: Record<DiskCategory, number>;
  datasets: DatasetDisk[];
  leftovers: Leftover[];
  leftover_bytes: number;
  /** Backups: where they live and what they take beyond the live files (hard links to them cost nothing). */
  backups: BackupUse | null;
  /** The last Clean up or Compact of the past few minutes (rpc.ts fills it in). */
  last_job?: { kind: string; status: string; detail: string | null; error: string | null; finished_at: string } | null;
};

/** Leftovers older than this are fair game (a just-created work folder may belong to a job starting now). */
const SETTLE_MS = 10 * 60_000;

const ACTIVE = new Set(["queued", "running"]);

function mtime(p: string): number {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Files the Directory no longer needs, and safe to delete now:
 * - an import's staging folder (imports/<job>) once that job is done, failed or stopped, or its row is gone;
 * - DuckDB spill folders of an engine that isn't running any more (tmp/p<gen>-<pid>, another pid, not alive);
 * - other work files in tmp/ and people versions other than the current one (a crash, a failed or stopped import
 *   or compaction leaves them), only while no Directory job is running and once they're a few minutes old;
 * - copies an interrupted restore left (source.before-*), and source row files a failed import left half written
 *   (source/ds=<id>/*.tmp);
 * - the same staging and spill folders in the working space for big imports (<working space>/climbos-work, another
 *   drive: working-space.ts), listed with their full path.
 * A queued or running job's files are never listed.
 */
export function findLeftovers(
  root: string,
  o: { jobs: JobInfo[]; currentPeople: string | null; pid?: number; now?: number; alive?: (pid: number) => boolean },
): Leftover[] {
  const pid = o.pid ?? process.pid;
  const now = o.now ?? Date.now();
  const alive = o.alive ?? processAlive;
  const byId = new Map(o.jobs.map((j) => [j.id, j]));
  const anyActive = o.jobs.some((j) => ACTIVE.has(j.status));
  const settled = (p: string) => now - mtime(p) > SETTLE_MS;
  const out: Leftover[] = [];
  const add = (path: string, kind: LeftoverKind, job: JobInfo | null = null) => out.push({ path, kind, bytes: dirBytes(path) || fileBytes(path), job_id: job?.id ?? null, dataset_id: job?.dataset_id ?? null });

  const ws = new WorkingSpace(root).get();
  const work = ws && existsSync(join(ws, "climbos-work")) ? join(ws, "climbos-work") : null;
  for (const dir of [join(root, "imports"), ...(work ? [join(work, "imports")] : [])])
    for (const name of list(dir)) {
      const p = join(dir, name);
      const job = byId.get(name) ?? null;
      if (job ? ACTIVE.has(job.status) : !settled(p)) continue;
      add(p, "import", job);
    }
  if (work) {
    for (const name of list(join(work, "spill"))) {
      const owner = Number(name.match(/^p\d+-(\d+)$/)?.[1] ?? NaN);
      if (Number.isFinite(owner) && owner !== pid && !alive(owner)) add(join(work, "spill", name), "spill");
    }
  }
  for (const name of list(join(root, "tmp"))) {
    const p = join(root, "tmp", name);
    const spill = name.match(/^p\d+-(\d+)$/);
    if (spill) {
      const owner = Number(spill[1]);
      if (owner !== pid && !alive(owner)) add(p, "spill");
      continue;
    }
    if (!anyActive && settled(p)) add(p, "work");
  }
  const current = o.currentPeople ? basename(o.currentPeople) : null;
  if (!anyActive) {
    for (const name of list(join(root, "people"))) {
      const p = join(root, "people", name);
      if (name !== current && settled(p)) add(p, "version");
    }
    for (const name of list(root)) if (/^source\.before-/.test(name)) add(join(root, name), "restore");
    for (const ds of list(join(root, "source")).filter((d) => d.startsWith("ds=")))
      for (const name of list(join(root, "source", ds))) if (name.endsWith(".tmp")) add(join(root, "source", ds, name), "work");
  }
  return out;
}

/** The backups of the Directory at `root` (its data folder is the parent: <data>/directory). */
function measureBackups(root: string): BackupUse | null {
  try {
    return backupUse(dirname(root), root);
  } catch {
    return null;
  }
}

function fileBytes(p: string): number {
  try {
    const s = statSync(p);
    return s.isFile() ? s.size : 0;
  } catch {
    return 0;
  }
}

export function freeBytes(dir: string): number | null {
  try {
    const s = statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

const CATEGORY: Record<string, DiskCategory> = {
  people: "people",
  delta: "people",
  source: "people",
  "manifest.json": "people",
  search: "search",
  index: "search",
  "rebuild-dirty": "search",
  "rebuild-state.json": "search",
  companies: "companies",
  aiclean: "cleanup",
  rejects: "rejects",
};

/**
 * Each dataset's weight in the merged people: a person in k datasets counts 1/k in each, so the weights add up to
 * the number of people. Read from the people's dataset_ids (one column of the Parquet files).
 */
export async function datasetWeights(store: DirectoryStore): Promise<Map<string, number>> {
  if (!store.manifest.people) return new Map();
  const c = await store.duck.connect();
  try {
    const r = await rows<{ ds: string; w: number }>(
      c,
      `select ds, sum(w) as w from (select unnest(dataset_ids) as ds, 1.0 / len(dataset_ids) as w from ${store.peopleSql()} where len(dataset_ids) > 0) group by ds`,
    );
    return new Map(r.map((x) => [String(x.ds), Number(x.w)]));
  } finally {
    c.closeSync();
  }
}

/**
 * Measures the Directory's folder. `weights` (datasetWeights) splits the shared space; datasets without people
 * (a company-only dataset, one still importing) get their own files only.
 */
export function measureDisk(
  store: DirectoryStore,
  model: DirectoryModel | null,
  o: { datasets: string[]; jobs: JobInfo[]; weights: Map<string, number>; pid?: number; now?: number; alive?: (pid: number) => boolean },
): DiskReport {
  const t0 = Date.now();
  const root = store.root;
  const leftovers = findLeftovers(root, { jobs: o.jobs, currentPeople: store.manifest.people, pid: o.pid, now: o.now, alive: o.alive });
  const leftoverBytes = leftovers.reduce((s, l) => s + l.bytes, 0);
  const categories: Record<DiskCategory, number> = { people: 0, search: 0, companies: 0, cleanup: 0, rejects: 0, leftovers: leftoverBytes, other: 0 };
  for (const name of list(root)) {
    const p = join(root, name);
    const bytes = dirBytes(p) || fileBytes(p);
    const within = leftovers.filter((l) => l.path === p || l.path.startsWith(`${p}/`)).reduce((s, l) => s + l.bytes, 0);
    categories[CATEGORY[name] ?? "other"] += bytes - within;
  }
  const total = Object.values(categories).reduce((s, n) => s + n, 0);

  const sourceRoot = model?.sourceRoot ?? join(root, "source");
  const own = o.datasets.map((id) => {
    const source = dirBytes(join(sourceRoot, `ds=${id}`));
    const rejects = fileBytes(join(root, "rejects", `${id}.csv`));
    const left = leftovers.filter((l) => l.dataset_id === id).reduce((s, l) => s + l.bytes, 0);
    return { id, source, rejects, left };
  });
  const ownTotal = own.reduce((s, d) => s + d.source + d.rejects + d.left, 0);
  const weightTotal = o.datasets.reduce((s, id) => s + (o.weights.get(id) ?? 0), 0);
  const sharedTotal = Math.max(0, total - ownTotal);
  const peopleShared = Math.max(0, categories.people - own.reduce((s, d) => s + d.source, 0));
  // With no people yet (every dataset still importing), the shared space is split evenly.
  const shareOf = (id: string) => (weightTotal > 0 ? (o.weights.get(id) ?? 0) / weightTotal : o.datasets.length ? 1 / o.datasets.length : 0);

  // Whole bytes that still add up: each dataset's share is rounded down and what's left goes to the largest shares.
  const shares = own.map((d) => ({ id: d.id, share: shareOf(d.id), exact: shareOf(d.id) * sharedTotal }));
  const rounded = shares.map((s) => Math.floor(s.exact));
  let rest = o.datasets.length ? sharedTotal - rounded.reduce((s, n) => s + n, 0) : 0;
  for (const i of shares.map((_, i) => i).sort((a, b) => (shares[b]!.exact % 1) - (shares[a]!.exact % 1))) {
    if (rest <= 0) break;
    rounded[i]!++;
    rest--;
  }

  const datasets: DatasetDisk[] = own.map((d, i) => {
    const share = shares[i]!.share;
    const sharedPart = rounded[i]!;
    const people = d.source + Math.min(sharedPart, Math.round(share * peopleShared));
    const search = Math.min(sharedPart - (people - d.source), Math.round(share * categories.search));
    const bytes = d.source + d.rejects + d.left + sharedPart;
    return { id: d.id, bytes, people, search, shared: bytes - people - search - d.rejects - d.left, rejects: d.rejects, leftovers: d.left, share };
  });

  return {
    measured_at: new Date().toISOString(),
    ms: Date.now() - t0,
    total,
    free: freeBytes(existsSync(root) ? root : "/"),
    categories,
    datasets,
    // In the Directory's folder: relative; in the working space on another drive: the full path.
    leftovers: leftovers.map((l) => ({ ...l, path: l.path.startsWith(`${root}/`) ? l.path.slice(root.length + 1) : l.path })),
    leftover_bytes: leftoverBytes,
    backups: measureBackups(root),
  };
}
