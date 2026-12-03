"use client";

// Admin › Data sources › Link ranks (Common Crawl): where this Mac's copy of the rank file stands, and every other
// team Mac's. Nothing to press: the row's switch turns it on or off for the whole team, and each Mac downloads on
// its own idle time (plugged in, idle, Wi-Fi or Ethernet), pausing when it's used. While anything is under way the
// bar shows with what is happening and what is slow; the status is read every 3 s then, every 15 s otherwise.

import { useEffect, useState } from "react";
import { ProgressBar } from "@/components/progress";
import { rankFileState } from "@/app/admin/rank-file-actions";
import { duration, gb, rankBusy, teamLine, type RankFileState, type RankFileStatus, type RankIndexInUse } from "@/lib/rank-file";
import { when } from "../format";

const millions = (n: number) => `${(n / 1e6).toFixed(1)} million`;

function InUse({ c, lead }: { c: RankIndexInUse; lead: string }) {
  return (
    <p className="text-meta text-fg-2">
      {lead} <span className="tnum">{millions(c.count)}</span> sites from {c.release}, <span className="tnum">{gb(c.indexBytes)}</span> on this Mac, updated {when(c.builtAt)}.
    </p>
  );
}

function Elapsed({ since, now }: { since?: string; now: number }) {
  const t = since ? Date.parse(since) : NaN;
  if (Number.isNaN(t)) return null;
  return <span className="tnum shrink-0">{duration(Math.max(0, Math.round((now - t) / 1000)))}</span>;
}

function Body({ s, now }: { s: RankFileStatus; now: number }) {
  switch (s.state) {
    case "downloading":
    case "building":
    case "checking":
      return (
        <div className="flex flex-col gap-1.5">
          <ProgressBar percent={s.percent ?? null} label="Preparing Common Crawl's rank file" />
          <p className="flex justify-between gap-3 text-meta text-fg-2">
            <span aria-live="polite">{s.detail}</span>
            <Elapsed since={s.startedAt} now={now} />
          </p>
        </div>
      );
    case "paused":
      return (
        <div className="flex flex-col gap-1.5">
          <ProgressBar percent={s.percent ?? null} label="Common Crawl's rank file, paused" />
          <p className="text-meta text-fg-2" aria-live="polite">
            {s.detail}. Resumes where it stopped.
          </p>
        </div>
      );
    case "waiting":
      return (
        <div className="flex flex-col gap-1.5">
          {typeof s.percent === "number" ? <ProgressBar percent={s.percent} label="Common Crawl's rank file, waiting" /> : null}
          <p className="text-meta text-fg-2" aria-live="polite">
            {s.detail}.
          </p>
        </div>
      );
    case "ready":
      return (
        <p className="text-meta text-fg-2">
          In use: <span className="tnum">{millions(s.count)}</span> sites from {s.release}, <span className="tnum">{gb(s.indexBytes)}</span> on this Mac, updated {when(s.builtAt)}.
          {s.checkedAt ? <> Checked for a new file {when(s.checkedAt)}.</> : null}
        </p>
      );
    case "failed":
      return <p className="text-meta text-red">The last try failed: {s.error} It tries again later on its own.</p>;
    case "off":
      return <p className="text-meta text-fg-2">Off: no Mac keeps the rank file and no link ranks show. On, each Mac downloads 2.5 GB on its own idle time and keeps about 1.2 GB.</p>;
    default:
      return <p className="text-meta text-fg-2">Not downloaded yet. It downloads when this Mac is idle, plugged in and on Wi-Fi or Ethernet: 2.5 GB, about 1.2 GB on disk.</p>;
  }
}

export function RankFileStatus({ initial }: { initial: RankFileState }) {
  const [state, setState] = useState(initial);
  const [now, setNow] = useState(() => Date.now());
  const s = state.status;
  const busy = rankBusy(s);

  useEffect(() => {
    if (!state.available) return;
    const t = setInterval(
      async () => {
        try {
          setState(await rankFileState());
        } catch {
          // Keep what's shown; the next read tries again.
        }
        setNow(Date.now());
      },
      busy ? 3_000 : 15_000,
    );
    return () => clearInterval(t);
  }, [busy, state.available]);

  if (!state.available) return <p className="text-meta text-fg-2">Only in the Mac app: each Mac keeps its own copy of the rank file.</p>;
  const current = "current" in s ? s.current : undefined;
  const others = (state.team ?? []).filter((c) => !c.thisMac);
  return (
    <div className="flex flex-col gap-1.5" data-rank-file={s.state}>
      <Body s={s} now={now} />
      {current && s.state !== "ready" ? <InUse c={current} lead="In use meanwhile:" /> : null}
      {others.length ? (
        <ul className="flex flex-col gap-0.5 text-meta text-fg-2" aria-label="Other team Macs">
          {others.map((c) => (
            <li key={c.deviceId}>{teamLine(c)}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
