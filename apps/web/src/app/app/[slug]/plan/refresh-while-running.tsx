"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useJobRequest } from "@/lib/use-job-request";
import { JobProgressPanel, PendingProgress } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";

const GIVE_UP_MS = 15 * 60_000;

/**
 * Shown while an audit is running. With the worker, it follows the audit's job
 * request (Realtime, polling only as a fallback) and refreshes the page once
 * when it ends. Without one (the audit runs inside another request), it
 * refreshes every few seconds while the tab is visible, for up to 15 minutes.
 */
export function RefreshWhileRunning({ requestId, everyMs = 5_000 }: { requestId?: string | null; everyMs?: number }) {
  return requestId ? <FollowJob requestId={requestId} /> : <RefreshEvery everyMs={everyMs} />;
}

function FollowJob({ requestId }: { requestId: string }) {
  const router = useRouter();
  const job = useJobRequest(requestId);
  const finished = job.state === "done" || job.state === "failed";
  const refreshed = useRef(false);
  useEffect(() => {
    if (!finished || refreshed.current) return;
    refreshed.current = true;
    router.refresh();
  }, [finished, router]);
  return <JobProgressPanel job={job} title="Checking your website" stages={JOB_STAGES.site_audit} />;
}

function RefreshEvery({ everyMs }: { everyMs: number }) {
  const router = useRouter();
  useEffect(() => {
    const started = Date.now();
    const id = setInterval(() => {
      if (Date.now() - started > GIVE_UP_MS) clearInterval(id);
      else if (!document.hidden) router.refresh();
    }, everyMs);
    return () => clearInterval(id);
  }, [everyMs, router]);
  // Nothing reports back from an audit running inside another request: estimate.
  return <PendingProgress pending stages={JOB_STAGES.site_audit} expectedMs={45_000} title="Checking your website" />;
}
