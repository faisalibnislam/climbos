"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { JobRow } from "./jobs";

export type JobProgress =
  | { state: "idle" }
  | { state: "waiting"; status: "queued" | "running"; retrying: boolean }
  | { state: "done"; result: unknown }
  | { state: "failed"; error: string };

const GIVE_UP_MS = 5 * 60_000;

/**
 * Follows a job request until it finishes: listens for changes over Supabase
 * Realtime when it can, and polls the row every few seconds either way (the
 * row's select policy limits it to workspace members). Gives up after five
 * minutes, since a job that hasn't moved by then means the worker is down.
 */
export function useJobRequest(id: string | null | undefined): JobProgress {
  const [progress, setProgress] = useState<{ id: string; value: JobProgress } | null>(null);

  useEffect(() => {
    if (!id) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    const supabase = createClient();

    const apply = (row: JobRow | null) => {
      if (stopped || !row) return false;
      if (row.status === "done") setProgress({ id, value: { state: "done", result: row.result } });
      else if (row.status === "failed") setProgress({ id, value: { state: "failed", error: row.error ?? "The job failed." } });
      else {
        setProgress({ id, value: { state: "waiting", status: row.status, retrying: row.attempts > 0 && row.status === "queued" } });
        return false;
      }
      stop();
      return true;
    };

    const poll = async () => {
      if (stopped) return;
      const { data } = await supabase.from("job_requests").select("status, result, error, attempts").eq("id", id).maybeSingle();
      if (apply(data as JobRow | null)) return;
      if (Date.now() - startedAt > GIVE_UP_MS) {
        setProgress({ id, value: { state: "failed", error: "This is taking too long. The background worker may be offline; try again later." } });
        stop();
        return;
      }
      timer = setTimeout(poll, Date.now() - startedAt < 30_000 ? 2_000 : 5_000);
    };

    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel(`job_request:${id}`)
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "job_requests", filter: `id=eq.${id}` }, (payload) =>
          apply(payload.new as JobRow),
        )
        .subscribe();
    } catch {
      channel = null; // Polling alone still works.
    }

    function stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (channel) void supabase.removeChannel(channel);
    }

    void poll();
    return stop;
  }, [id]);

  if (!id) return { state: "idle" };
  return progress?.id === id ? progress.value : { state: "waiting", status: "queued", retrying: false };
}
