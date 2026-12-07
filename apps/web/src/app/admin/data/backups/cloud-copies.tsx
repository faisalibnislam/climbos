"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Section, toast } from "@/components/ui";
import { PendingProgress, ProgressBar } from "@/components/progress";
import { bytes, dataRpc, when, type DataRole } from "../data-ui";
import type { RollbackTarget } from "./rollback";

// Admin › Data › Backups › Cloud copies (Mac app, Rust: data/cloud_backup.rs): once a day one of the team's Macs
// encrypts the newest backup's database and keeps it on the team's relay (7 daily + 4 weekly). Owners and Admins
// see the copies and can upload today's now; the Owner can restore from one: it's downloaded and decrypted here with
// a progress bar, then the usual "Put everything back" confirmation (rollback.tsx) takes over.

type CloudCopy = { name: string; size: number; uploaded: number; meta?: { created?: string; device?: string } };
type CloudState = { last_ok_ms?: number; last_ok_day?: string; last_bytes?: number; last_error?: string; last_skip?: string; last_backup_created?: string };
type Fetch = { state?: "running" | "ready" | "failed"; name?: string; stage?: string; detail?: string; percent?: number; cloud_id?: string; error?: string } | null;
type Status = { available: boolean; state: CloudState; fetch: Fetch; policy: { daily: number; weekly: number; min_battery: number } };

const err = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** "2026-12-07.cbak" → "7 Dec 2026" */
const dayOf = (name: string) => new Date(`${name.slice(0, 10)}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function CloudCopies({
  role,
  start,
  busy,
  rollback,
}: {
  role: DataRole;
  start: (name: string, args?: Record<string, unknown>, tag?: string) => Promise<unknown>;
  busy: string | null;
  rollback: { ask: (t: RollbackTarget) => Promise<void>; busy: boolean };
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [copies, setCopies] = useState<CloudCopy[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetch, setFetch] = useState<Fetch>(null);
  const owner = role === "owner";
  const ask = useRef(rollback.ask);
  useEffect(() => {
    ask.current = rollback.ask;
  }, [rollback.ask]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const s = await dataRpc<Status>("climbos_data_cloud_status", {});
      setStatus(s);
      setFetch(s.fetch);
      if (s.available) {
        try {
          const l = await dataRpc<{ copies: CloudCopy[] }>("climbos_data_cloud_list", {});
          setCopies(l.copies);
          setListError(null);
        } catch (e) {
          setListError(err(e));
        }
      }
    } catch (e) {
      setListError(err(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // Follows a download until the copy is ready, then opens the rollback's confirmation for it.
  const running = fetch?.state === "running";
  useEffect(() => {
    if (!running) return;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const s = await dataRpc<Status>("climbos_data_cloud_status", {});
        if (stopped) return;
        setFetch(s.fetch);
        if (s.fetch?.state === "ready" && s.fetch.cloud_id) {
          stopped = true;
          void ask.current({ cloud_id: s.fetch.cloud_id });
        }
      } catch {
        // asked again next tick
      }
    }, 700);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [running]);

  const restore = async (c: CloudCopy) => {
    try {
      const r = await dataRpc<{ fetch: Fetch }>("climbos_data_cloud_fetch", { name: c.name });
      setFetch(r.fetch);
    } catch (e) {
      toast("Couldn't download that cloud copy", { description: err(e), tone: "error" });
    }
  };

  const st = status?.state ?? {};
  const policy = status?.policy;
  return (
    <Section
      title="Cloud copies"
      description={`Encrypted on this Mac before upload; the team's relay keeps ${policy?.daily ?? 7} daily and ${policy?.weekly ?? 4} weekly copies.`}
      actions={
        status?.available ? (
          <Button size="sm" pending={busy === "climbos_data_cloud_upload_now"} onClick={() => void start("climbos_data_cloud_upload_now").then(() => setTimeout(() => void load(), 1500))}>
            Upload now
          </Button>
        ) : null
      }
    >
      <PendingProgress pending={loading && !status} stages={["Reading this Mac's cloud copy record", "Asking the team's relay for its copies"]} expectedMs={1500} />
      {status && !status.available ? <p className="truncate text-meta text-fg-2">Cloud copies start once this Mac is in a team.</p> : null}
      {status?.available ? (
        <p className="tnum truncate text-meta text-fg-2">
          {st.last_ok_ms ? `Last copy ${when(new Date(st.last_ok_ms).toISOString())}${st.last_bytes ? ` · ${bytes(st.last_bytes)}` : ""}` : "No copy uploaded from this Mac yet."}
          {` Uploads wait on battery under ${policy?.min_battery ?? 50}%.`}
        </p>
      ) : null}
      {st.last_error ? (
        <p role="status" className="text-meta text-amber">
          Last try: {st.last_error}
        </p>
      ) : null}
      {listError ? (
        <p role="status" className="text-meta text-amber">
          {listError}
        </p>
      ) : null}

      {fetch && fetch.state !== "ready" && fetch.name ? (
        <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface p-3">
          <ProgressBar percent={fetch.state === "failed" ? 100 : (fetch.percent ?? 0)} tone={fetch.state === "failed" ? "failed" : "working"} label={`Cloud copy of ${dayOf(fetch.name)}: ${fetch.stage ?? ""}`} />
          <p className={`flex justify-between gap-3 text-meta ${fetch.state === "failed" ? "text-red" : "text-fg-2"}`}>
            <span aria-live="polite" className="truncate">
              {fetch.state === "failed" ? `Couldn't restore from the ${dayOf(fetch.name)} copy: ${fetch.error ?? ""}` : (fetch.detail ?? fetch.stage)}
            </span>
            {fetch.state === "running" ? <span className="tnum shrink-0">{Math.round(fetch.percent ?? 0)}%</span> : null}
          </p>
        </div>
      ) : null}

      {copies?.length ? (
        <ul className="divide-y divide-line rounded-card border border-line">
          {copies.map((c) => (
            <li key={c.name} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1 basis-72">
                <p className="text-ui font-medium">{dayOf(c.name)}</p>
                <p className="tnum truncate text-meta text-fg-2">
                  {c.meta?.created ? `Backup from ${when(c.meta.created)}` : "Encrypted backup"} · {bytes(c.size)}
                </p>
              </div>
              {owner ? (
                <Button variant="danger" size="sm" disabled={rollback.busy || running} onClick={() => void restore(c)}>
                  Restore from cloud copy…
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : status?.available && copies && !listError ? (
        <p className="truncate text-meta text-fg-2">No cloud copies yet: the first goes up after 3:00, or upload one now.</p>
      ) : null}
    </Section>
  );
}
