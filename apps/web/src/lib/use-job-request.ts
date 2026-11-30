"use client";

import { useEffect, useState } from "react";
import type { JobProgressInfo, JobRow } from "./jobs";

export type JobProgress =
  | { state: "idle" }
  | { state: "waiting"; status: "queued" | "running"; retrying: boolean; progress?: JobProgressInfo | null; startedAt?: number }
  | { state: "done"; result: unknown }
  | { state: "failed"; error: string };

/** A job the worker hasn't started after this long means the worker is down. */
const GIVE_UP_MS = 5 * 60_000;
/** A job the worker is running may take this long (bulk enrichment has a 20-minute budget). */
const RUNNING_MAX_MS = 30 * 60_000;

/**
 * Follows a job request until it finishes. Listens for changes over Supabase
 * Realtime; while that is connected it only reads the row once (to catch a
 * change made before the subscription started). Without Realtime it polls the
 * row every few seconds, pausing while the tab is hidden. The row's select
 * policy limits it to workspace members. Gives up when the worker hasn't
 * started the job after five minutes (it's probably down) or a running job
 * passes 30 minutes. Supabase's browser
 * client is loaded only when there is a job to follow.
 */
export function useJobRequest(id: string | null | undefined): JobProgress {
  const [progress, setProgress] = useState<{ id: string; value: JobProgress } | null>(null);

  useEffect(() => {
    if (!id) return;
    let stopped = false;
    let live = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    let removeChannel: (() => void) | undefined;
    const startedAt = Date.now();
    let running = false;
    const overdue = () => Date.now() - startedAt > (running ? RUNNING_MAX_MS : GIVE_UP_MS);

    function stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (giveUp) clearTimeout(giveUp);
      removeChannel?.();
    }

    const apply = (row: JobRow | null) => {
      if (stopped || !row) return false;
      if (row.status === "done") setProgress({ id, value: { state: "done", result: row.result } });
      else if (row.status === "failed") setProgress({ id, value: { state: "failed", error: row.error ?? "The job failed." } });
      else {
        running = row.status === "running";
        setProgress({ id, value: { state: "waiting", status: row.status, retrying: row.attempts > 0 && row.status === "queued", progress: row.progress ?? null, startedAt } });
        return false;
      }
      stop();
      return true;
    };
    const timedOut = () => {
      if (stopped) return;
      setProgress({ id, value: { state: "failed", error: "This is taking too long. The background worker may be offline; try again later." } });
      stop();
    };

    void import("@/lib/supabase/client").then(({ createClient }) => {
      if (stopped) return;
      const supabase = createClient();
      const read = async () => {
        const { data } = await supabase.from("job_requests").select("status, result, error, attempts, progress").eq("id", id).maybeSingle();
        return apply(data as JobRow | null);
      };
      // One polling chain at most: `polling` is set while a poll is awaiting its read, so a
      // Realtime drop arriving then (no timer yet) doesn't start a second chain that stop() can't clear.
      let polling = false;
      const poll = async () => {
        timer = undefined;
        if (stopped || live || polling) return;
        polling = true;
        try {
          if (!document.hidden && (await read())) return;
        } finally {
          polling = false;
        }
        if (overdue()) return timedOut();
        if (!stopped && !live && !timer) timer = setTimeout(poll, Date.now() - startedAt < 30_000 ? 2_000 : 5_000);
      };
      // Realtime or not, a job that hasn't finished after five minutes is reported once more from the row.
      // Realtime or not: re-read the row at the limit; a job that's running gets longer.
      const check = () =>
        void read().then((done) => {
          if (done || stopped) return;
          if (overdue()) timedOut();
          else giveUp = setTimeout(check, 60_000);
        });
      giveUp = setTimeout(check, GIVE_UP_MS);

      try {
        const channel = supabase
          .channel(`job_request:${id}`)
          .on("postgres_changes", { event: "UPDATE", schema: "public", table: "job_requests", filter: `id=eq.${id}` }, (payload) =>
            apply(payload.new as JobRow),
          )
          .subscribe((status) => {
            if (status === "SUBSCRIBED") {
              live = true;
              if (timer) clearTimeout(timer);
              timer = undefined;
              void read();
            } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
              live = false;
              if (!stopped && !timer && !polling) void poll();
            }
          });
        removeChannel = () => void supabase.removeChannel(channel);
      } catch {
        // Polling alone still works.
      }
      void poll();
    });

    return stop;
  }, [id]);

  if (!id) return { state: "idle" };
  return progress?.id === id ? progress.value : { state: "waiting", status: "queued", retrying: false, progress: null };
}
