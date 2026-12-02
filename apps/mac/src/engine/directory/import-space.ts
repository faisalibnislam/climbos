import { closeSync, openSync, readSync } from "node:fs";
import { freeBytes, freeFloor } from "./duck";
import { HUGE_IMPORT_BYTES, HUGE_IMPORT_ROWS, isHugeImport } from "./import";
import type { WorkingSpaceView } from "./working-space";

// The import dialog's up-front space check (the owner, 2026-12-02): from the file's size and its rows (sampled), about
// how much the Directory grows on the Mac and how much temporary space the import needs at its peak, against the free
// space of the disks it will use; a warning when they look short (with the working space suggested), never a block.

/**
 * Measured on Apollo-style CSVs (12M rows, 6.1 GB and 4M rows, 2.0 GB, 37 columns; HANDOFF "Big imports and disk
 * space"): the Directory grew by 0.18-0.23 of the file's size without its source rows (people, indexes, search table,
 * companies), and 0.08-0.09 more with them; staging and spill files peaked at 0.5-0.8. Rounded up, so a warning comes
 * before a stop rather than after.
 */
export const FINAL_PER_BYTE = 0.25;
export const SOURCE_PER_BYTE = 0.1;
export const TEMP_PER_BYTE = 0.8;

export type ImportSpaceCheck = {
  bytes: number;
  rows: number;
  /** More than HUGE_IMPORT_ROWS rows or HUGE_IMPORT_BYTES: its source rows won't be kept. */
  huge: boolean;
  huge_rows: number;
  huge_bytes: number;
  /** About what the Directory grows by on the Mac. */
  final_bytes: number;
  /** About the most temporary space the import uses at once. */
  temp_bytes: number;
  /** Where the temporary files go: the working space on another drive, or this Mac. */
  temp_on: "working_space" | "mac";
  working_space: string | null;
  mac_free: number | null;
  temp_free: number | null;
  /** What each disk keeps free. */
  floor: number;
  /** The disks look short: the import may stop for space (it can still be started). */
  short: boolean;
  /** Plain words for the dialog. */
  message: string;
};

/** About how many rows a text file has, from its first few MB (lines per byte), when nothing better is known. */
export function sampleRows(path: string, bytes: number): number {
  const want = Math.min(bytes, 4 * 1024 * 1024);
  if (!want) return 0;
  const buf = Buffer.alloc(want);
  const fd = openSync(path, "r");
  try {
    const n = readSync(fd, buf, 0, want, 0);
    let lines = 0;
    for (let i = 0; i < n; i++) if (buf[i] === 10) lines++;
    // The whole file: its lines (the last may have no line break) less the header; else lines per byte, scaled.
    if (n >= bytes) return Math.max(0, lines + (n > 0 && buf[n - 1] !== 10 ? 1 : 0) - 1);
    return Math.round((Math.max(1, lines - 1) / n) * bytes);
  } finally {
    closeSync(fd);
  }
}

const gb = (b: number) => `${(b / 1e9).toFixed(b < 1e10 ? 1 : 0)} GB`;

export function importSpaceCheck(o: { bytes: number; rows: number; directoryRoot: string; ws: WorkingSpaceView | null }): ImportSpaceCheck {
  const huge = isHugeImport(o.rows, o.bytes);
  const final = Math.round(o.bytes * (FINAL_PER_BYTE + (huge ? 0 : SOURCE_PER_BYTE)));
  const temp = Math.round(o.bytes * TEMP_PER_BYTE);
  const floor = freeFloor();
  const macFree = finite(freeBytes(o.directoryRoot));
  const onWs = !!o.ws?.available && !!o.ws.path;
  const tempFree = onWs ? o.ws!.free : macFree;
  // On one disk the final data and the temporary files add up; on two, each disk has its own share.
  const macNeed = final + (onWs ? 0 : temp);
  const macShort = macFree !== null && macFree - floor < macNeed;
  const tempShort = onWs && tempFree !== null && tempFree - floor < temp;
  const short = macShort || tempShort;
  const parts = [`About ${gb(final)} more on this Mac when done, and up to ${gb(temp)} of temporary files ${onWs ? `on the working space (${o.ws!.path})` : "on this Mac"} while it runs.`];
  if (huge) parts.push(`This file is very large (more than ${(HUGE_IMPORT_ROWS / 1e6).toFixed(0)}M rows or ${gb(HUGE_IMPORT_BYTES)}): climbOS won't keep a separate copy of its original rows.`);
  if (macShort) parts.push(`This Mac has ${gb(macFree!)} free and always keeps ${gb(floor)}: that looks short.${onWs ? "" : " Choosing a working space on another drive (Settings) moves the temporary files there."}`);
  if (tempShort) parts.push(`The working space has ${gb(tempFree!)} free and keeps ${gb(floor)}: that looks short.`);
  if (short) parts.push("You can still start it; if a disk gets down to its last 10 GB the import stops and says how much more it needed.");
  return {
    bytes: o.bytes,
    rows: o.rows,
    huge,
    huge_rows: HUGE_IMPORT_ROWS,
    huge_bytes: HUGE_IMPORT_BYTES,
    final_bytes: final,
    temp_bytes: temp,
    temp_on: onWs ? "working_space" : "mac",
    working_space: onWs ? o.ws!.path : null,
    mac_free: macFree,
    temp_free: tempFree,
    floor,
    short,
    message: parts.join(" "),
  };
}

function finite(n: number | null): number | null {
  return n !== null && Number.isFinite(n) ? n : null;
}
