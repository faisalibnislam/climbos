// Common Crawl's link ranks in climbOS for Mac (1.5.01): each Mac keeps its own copy of the rank file and fetches it
// on its own idle time (apps/mac/src-tauri/src/ranks_auto.rs). The shapes /__climbos/admin/rank-file answers with,
// and the words the Data sources card shows. The team shares only the switch and each Mac's status.

import type { RankStatus } from "@climbos/seo";

/** The index in use while a new release downloads beside it. */
export type RankIndexInUse = { release: string; count: number; indexBytes: number; builtAt: string };

export type RankFileStatus =
  | (RankStatus & { checkedAt?: string; current?: RankIndexInUse })
  | { state: "checking"; detail: string; percent?: number | null; updatedAt?: string; startedAt?: string; current?: RankIndexInUse }
  | { state: "paused"; release: string; percent: number | null; detail: string; reason: string; updatedAt: string; startedAt: string; current?: RankIndexInUse }
  | { state: "waiting"; reason: string; detail: string; release?: string; percent?: number | null; updatedAt?: string; current?: RankIndexInUse }
  | { state: "off"; updatedAt?: string };

/** Another team Mac's copy, from its synced capability report (updated every 15 minutes). */
export type RankTeamCopy = { deviceId: string; name: string; thisMac: boolean; state: string | null; release: string | null; reportedAt: string | null };

export type RankFileState = { available: boolean; switchOn?: boolean; status: RankFileStatus; team?: RankTeamCopy[] };

export const RANK_DOWNLOAD_BYTES = 2.5e9;

/** Download, index or check under way: the card polls every few seconds and shows a bar. */
export const rankBusy = (s: RankFileStatus) => s.state === "downloading" || s.state === "building" || s.state === "checking";

export const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

export const duration = (s: number) => (s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s` : `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} min`);

const STATE_WORDS: Record<string, string> = {
  ready: "Ready",
  downloading: "Downloading",
  building: "Indexing",
  checking: "Checking for a new file",
  paused: "Paused",
  waiting: "Waiting",
  failed: "Failed",
  off: "Off",
  missing: "Not downloaded",
};

/** A team Mac's line: "Mac mini: Ready (cc-main-2026-sep-oct-nov)". */
export function teamLine(c: RankTeamCopy): string {
  const state = c.state ? (STATE_WORDS[c.state] ?? c.state) : "No report yet";
  return `${c.name || "A Mac"}${c.thisMac ? " (this Mac)" : ""}: ${state}${c.release && c.state !== "off" ? ` (${c.release})` : ""}`;
}
