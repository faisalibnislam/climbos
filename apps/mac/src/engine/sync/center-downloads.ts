import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Transfer } from "./center-core";

// The Node engine's downloads for the sync center (main.ts): the local model
// being installed (models/service.ts) and Common Crawl's rank file, from the
// status file its builder writes (@climbos/seo cc-ranks.ts) every few seconds.
// Both are cheap: a field read and one small file, cached for 2 s.

type ModelProgress = { name: string; label: string; received: number; total: number; startedAt: number } | null;

const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
const mins = (s: number) => (s < 90 ? "about a minute" : s < 3600 ? `about ${Math.round(s / 60)} min` : `about ${(s / 3600).toFixed(1)} h`);

/** "120 MB of 480 MB · about 3 min left", and a note when it's slow (under 250 KB/s after 10 s). */
export function bytesProgress(done: number, total: number, startedAt: number, now: number): { detail: string; slow: string | null } {
  const secs = Math.max(0.001, (now - startedAt) / 1000);
  const rate = done / secs;
  const left = rate > 0 && total > done ? (total - done) / rate : null;
  const detail = `${mb(done)} of ${mb(total)}${left !== null && secs >= 3 ? ` · ${mins(left)} left` : ""}`;
  const slow = secs >= 10 && rate < 250_000 ? `Downloading slowly (${Math.round(rate / 1000)} KB/s). It carries on in the background.` : null;
  return { detail, slow };
}

type RankLive = { state: string; release?: string; percent?: number; detail?: string; updatedAt?: string; startedAt?: string };

export function nodeDownloads(opts: { dataDir: string; env: Record<string, string | undefined>; model: () => ModelProgress; now?: () => number }): () => Transfer[] {
  const now = opts.now ?? Date.now;
  const rankDir = opts.env.COMMONCRAWL_DIR?.trim() || join(opts.dataDir, "commoncrawl");
  let cache: { at: number; rank: Transfer[] } | null = null;
  const rank = (): Transfer[] => {
    const t = now();
    if (cache && t - cache.at < 2000) return cache.rank;
    const out: Transfer[] = [];
    try {
      for (const f of readdirSync(rankDir)) {
        if (!/^status-[a-z]+\.json$/.test(f)) continue;
        const path = join(rankDir, f);
        // A builder that stopped writing 10 minutes ago isn't running (cc-ranks.ts reads it the same way).
        if (t - statSync(path).mtimeMs > 10 * 60_000) continue;
        const s = JSON.parse(readFileSync(path, "utf8")) as RankLive;
        if (s.state !== "downloading" && s.state !== "building") continue;
        if (s.updatedAt && t - Date.parse(s.updatedAt) > 10 * 60_000) continue;
        out.push({
          id: `rank_${f}`,
          kind: "rank_file",
          label: s.state === "downloading" ? "Downloading the website rank file" : "Building the website rank file",
          done: typeof s.percent === "number" ? s.percent : 0,
          total: typeof s.percent === "number" ? 100 : null,
          unit: "percent",
          startedAt: s.startedAt ? Date.parse(s.startedAt) : t,
          detail: s.detail ?? null,
          slow: null,
        });
      }
    } catch {
      // No folder yet: nothing downloading.
    }
    cache = { at: t, rank: out };
    return out;
  };
  return () => {
    const out: Transfer[] = [];
    const m = opts.model();
    if (m) {
      const p = bytesProgress(m.received, m.total, m.startedAt, now());
      out.push({ id: `model_${m.name}`, kind: "model", label: `Downloading ${m.label}`, done: m.received, total: m.total, unit: "bytes", startedAt: m.startedAt, detail: p.detail, slow: p.slow });
    }
    return [...out, ...rank()];
  };
}
