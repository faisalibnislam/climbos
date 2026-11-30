"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useJobRequest } from "@/lib/use-job-request";
import { JobProgressPanel } from "@/components/progress";
import { Disclosure } from "@/components/ui";
import { JOB_STAGES } from "@/lib/job-stages";

type Result = { added?: number; with_consent?: number; consent_dropped?: number; free_mail_consumers?: number; skipped?: { line: number; reason: string }[] };

/** Follows a CSV import the worker is running and shows what it added. */
export function ImportJob({ requestId }: { requestId: string }) {
  const job = useJobRequest(requestId);
  const router = useRouter();
  const finished = job.state === "done" || job.state === "failed";
  useEffect(() => {
    if (finished) router.refresh();
  }, [finished, router]);

  if (job.state === "failed") return <p className="text-meta text-red">{job.error}</p>;
  if (job.state !== "done") return <JobProgressPanel job={job} title="Importing your file" stages={JOB_STAGES.leads_import} />;
  const r = (job.result ?? {}) as Result;
  const skipped = r.skipped ?? [];
  return (
    <div className="flex flex-col gap-1 text-meta text-fg-2">
      <p className="text-sage">Done: {r.added ?? 0} added{typeof r.with_consent === "number" && r.with_consent ? `, ${r.with_consent} with consent stated in the file` : ""}.</p>
      {r.consent_dropped ? (
        <p className="text-amber">
          {r.consent_dropped} {r.consent_dropped === 1 ? "person was" : "people were"} imported without consent, because the box confirming you have permission to contact them wasn&apos;t ticked.
        </p>
      ) : null}
      {r.free_mail_consumers ? (
        <p className="text-fg-2">{r.free_mail_consumers} {r.free_mail_consumers === 1 ? "person has" : "people have"} a personal email address, so they were saved as consumers.</p>
      ) : null}
      {skipped.length ? (
        <Disclosure summary={`${skipped.length} more ${skipped.length === 1 ? "row" : "rows"} skipped`} summaryClassName="text-fg-2">
          <ul className="mt-1 flex flex-col gap-0.5 text-fg-2">
            {skipped.slice(0, 50).map((s, i) => (
              <li key={i}>{s.reason}</li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </div>
  );
}
