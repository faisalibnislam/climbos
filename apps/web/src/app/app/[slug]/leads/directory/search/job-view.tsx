"use client";

// Follows the "Add all matching" job in the usual job progress panel. The
// live one reads job_requests; the fake one (tests, dev preview) plays the
// stages on a timer.

import { useEffect, useRef, useState } from "react";
import { JobProgressPanel } from "@/components/progress";
import { ADD_MATCHING_STAGES } from "@/lib/directory-search";
import { useJobRequest, type JobProgress } from "@/lib/use-job-request";

export type JobEnd = { ok: true; result: unknown } | { ok: false; error: string };
export type JobViewProps = { id: string; title: string; onEnd: (end: JobEnd) => void };

function useEndOnce(job: JobProgress, onEnd: (end: JobEnd) => void) {
  const ended = useRef(false);
  useEffect(() => {
    if (ended.current) return;
    if (job.state === "done") {
      ended.current = true;
      onEnd({ ok: true, result: job.result });
    } else if (job.state === "failed") {
      ended.current = true;
      onEnd({ ok: false, error: job.error });
    }
  }, [job, onEnd]);
}

export function LiveJob({ id, title, onEnd }: JobViewProps) {
  const job = useJobRequest(id);
  useEndOnce(job, onEnd);
  return <JobProgressPanel job={job} title={title} stages={ADD_MATCHING_STAGES} />;
}

/** Plays the stages, one every `stepMs`, then finishes with `result`. */
export function makeFakeJob({ stepMs = 1_200, result = { added: 42, already: 3, skipped: 0, limited: 0 } as unknown } = {}) {
  return function FakeJob({ title, onEnd }: JobViewProps) {
    const [step, setStep] = useState(0);
    const [startedAt] = useState(() => Date.now());
    useEffect(() => {
      const t = setInterval(() => setStep((s) => s + 1), stepMs);
      return () => clearInterval(t);
    }, []);
    const done = step >= ADD_MATCHING_STAGES.length;
    const job: JobProgress = done
      ? { state: "done", result }
      : {
          state: "waiting",
          status: "running",
          retrying: false,
          startedAt,
          progress: { stage: ADD_MATCHING_STAGES[step], detail: step === 0 ? "Counting is the slow part on big searches" : undefined, history: ADD_MATCHING_STAGES.slice(0, step) as unknown as string[] },
        };
    useEndOnce(job, onEnd);
    return <JobProgressPanel job={job} title={title} stages={ADD_MATCHING_STAGES} />;
  };
}
