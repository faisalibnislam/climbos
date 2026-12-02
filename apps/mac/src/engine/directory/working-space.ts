import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { freeBytes, freeFloor } from "./duck";

// "Working space for big imports" (the owner, 2026-12-02): a folder on another drive where big imports put their
// temporary, spill and staging files; the Directory itself stays on the Mac. Kept per Mac in
// <directory>/working-space.json (never synced: another Mac's drives aren't this one's). When the drive is unplugged
// or read-only, imports work on the Mac and say so.

export type WorkingSpaceView = {
  /** The chosen folder, or null for the Mac. */
  path: string | null;
  /** The chosen folder can be written to now. */
  available: boolean;
  /** Free space on it (bytes), null when it can't be read. */
  free: number | null;
  /** Why it isn't used, in plain words (null when it is, or when none is set). */
  note: string | null;
  /** The Directory's own folder on the Mac and its free space. */
  mac_path: string;
  mac_free: number | null;
  /** What every disk keeps free (bytes). */
  floor: number;
};

/** Where a job's working files go: `root` (a working space, or the Directory's folder), and a note when it fell back. */
export type WorkPlace = { root: string; onWorkingSpace: boolean; note: string | null };

const finite = (n: number) => (Number.isFinite(n) ? n : null);

export class WorkingSpace {
  private readonly file: string;

  constructor(private readonly directoryRoot: string) {
    this.file = join(directoryRoot, "working-space.json");
  }

  /** The chosen folder, or null. */
  get(): string | null {
    try {
      const v = JSON.parse(readFileSync(this.file, "utf8")) as { path?: unknown };
      return typeof v.path === "string" && v.path ? v.path : null;
    } catch {
      return null;
    }
  }

  /** Chooses a folder (checked first: it must exist and be writable), or goes back to the Mac with null. */
  set(path: string | null): WorkingSpaceView {
    if (path === null) {
      rmSync(this.file, { force: true });
      return this.view();
    }
    const why = unusable(path);
    if (why) throw new Error(why);
    writeFileSync(`${this.file}.tmp`, JSON.stringify({ path, set_at: new Date().toISOString() }, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
    return this.view();
  }

  view(): WorkingSpaceView {
    const path = this.get();
    const why = path ? unusable(path) : null;
    return {
      path,
      available: !!path && !why,
      free: path && !why ? finite(freeBytes(path)) : null,
      note: path && why ? `${why} Big imports work on this Mac until it's back.` : null,
      mac_path: this.directoryRoot,
      mac_free: finite(freeBytes(this.directoryRoot)),
      floor: freeFloor(),
    };
  }

  /** Checked before each job: the working space's climbos-work folder when usable, else the Directory's folder with a note. */
  place(): WorkPlace {
    const path = this.get();
    if (!path) return { root: this.directoryRoot, onWorkingSpace: false, note: null };
    const why = unusable(path);
    if (why) return { root: this.directoryRoot, onWorkingSpace: false, note: `${why} This import works on this Mac instead.` };
    const root = join(path, "climbos-work");
    mkdirSync(root, { recursive: true });
    return { root, onWorkingSpace: true, note: null };
  }
}

/** Why a folder can't be the working space (missing, not a folder, read-only), or null when it can. */
export function unusable(path: string): string | null {
  if (!path.startsWith("/")) return "Choose a folder on a drive (a full path).";
  if (!existsSync(path)) return `The working space ${path} isn't there (is the drive plugged in?).`;
  try {
    if (!statSync(path).isDirectory()) return `The working space ${path} isn't a folder.`;
    accessSync(path, constants.W_OK);
    const probe = join(path, `.climbos-probe-${process.pid}`);
    writeFileSync(probe, "");
    rmSync(probe, { force: true });
  } catch {
    return `climbOS can't write to the working space ${path} (it may be read-only).`;
  }
  return null;
}
