"use client";

// "Link ranks (Common Crawl)": download Common Crawl's rank file to this
// computer, or remove it. Shows the bar and what's happening while it
// downloads and indexes (about 10 minutes), then how long it took.

import { useEffect, useState } from "react";
import { useActionForm } from "@/components/action-form";
import { ProgressBar } from "@/components/progress";
import { Button } from "@/components/ui";
import { downloadRankFile, rankFileState, removeRankFile, type RankFileState } from "@/app/admin/rank-file-actions";
import { SettingRow } from "./setting-fields";

const duration = (s: number) => (s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`);
const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

export function RankFileControl({ initial, canChange }: { initial: RankFileState; canChange: boolean }) {
  const [state, setState] = useState(initial);
  const [now, setNow] = useState(() => Date.now());
  const busy = state.status.state === "downloading" || state.status.state === "building";
  const [watching, setWatching] = useState(busy);

  // While it downloads or indexes: the status every few seconds, and the clock.
  useEffect(() => {
    if (!watching) return;
    const t = setInterval(async () => {
      const next = await rankFileState();
      setState(next);
      setNow(Date.now());
      if (next.status.state !== "downloading" && next.status.state !== "building" && next.status.state !== "missing") setWatching(false);
    }, 3_000);
    return () => clearInterval(t);
  }, [watching]);

  const download = useActionForm(downloadRankFile, {
    confirm: { title: "Download Common Crawl's rank file?", body: "This Mac downloads 2.5 GB and keeps an index of about 1.2 GB. It takes around 10 minutes; you can leave the page.", confirmLabel: "Download" },
    onResult: (r) => {
      if (!r?.error) setWatching(true);
    },
  });
  const remove = useActionForm(removeRankFile, {
    confirm: { title: "Remove the rank file?", body: "Link ranks stop showing in the growth plan and on company pages. Downloading again takes 2.5 GB.", confirmLabel: "Remove", destructive: true },
    onResult: async () => setState(await rankFileState()),
  });
  const s = state.status;

  const control = !state.available ? null : !canChange ? null : s.state === "ready" ? (
    <form {...remove.form}>
      <Button type="submit" variant="secondary" size="sm" disabled={remove.pending}>
        Remove
      </Button>
    </form>
  ) : busy ? null : (
    <form {...download.form}>
      <Button type="submit" size="sm" disabled={download.pending}>
        {s.state === "failed" ? "Try again" : "Download"}
      </Button>
    </form>
  );

  return (
    <SettingRow
      label="Link ranks (Common Crawl)"
      settingKey="source_common_crawl_ranks"
      description="Each site's rank in Common Crawl's web graph, in the growth plan and on company pages. Download 2.5 GB, about 1.2 GB on disk, on this Mac only."
      control={control}
    >
      {!state.available ? (
        <p className="text-meta text-fg-2">Only in the Mac app: the rank file is kept on the computer.</p>
      ) : s.state === "downloading" || s.state === "building" ? (
        <div className="flex flex-col gap-1.5">
          <ProgressBar percent={s.percent} label="Preparing Common Crawl's rank file" />
          <p className="flex justify-between gap-3 text-meta text-fg-2">
            <span aria-live="polite">{s.detail}</span>
            <span className="tnum shrink-0">{duration(Math.max(0, Math.round((now - Date.parse(s.startedAt)) / 1000)))}</span>
          </p>
        </div>
      ) : s.state === "ready" ? (
        <p className="text-meta text-fg-2">
          Downloaded: <span className="tnum">{(s.count / 1e6).toFixed(1)} million</span> sites from {s.release}, <span className="tnum">{gb(s.indexBytes)}</span> on disk
          {s.tookSeconds !== undefined ? <>, took <span className="tnum">{duration(s.tookSeconds)}</span></> : null}.
        </p>
      ) : s.state === "failed" ? (
        <p className="text-meta text-red">The download failed: {s.error}</p>
      ) : (
        <p className="text-meta text-fg-2">Not downloaded. Until it is, no link ranks show anywhere.</p>
      )}
      {download.error || remove.error ? <p className="text-meta text-red">{download.error ?? remove.error}</p> : null}
    </SettingRow>
  );
}
