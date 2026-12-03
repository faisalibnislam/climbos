"use client";

// "Send a test to me" on the pre-launch checklist: the engine sends the first email, written for the first person,
// to the signed-in person's own address only (request_outreach_test_send), with a bar while it goes out.
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { sendCampaignTest } from "@/app/outreach-campaign-actions";
import { JobProgressPanel } from "@/components/progress";
import { Button } from "@/components/ui";
import { useJobRequest } from "@/lib/use-job-request";

export function TestSendButton({ slug, id, again, waiting }: { slug: string; id: string; again: boolean; waiting: string | null }) {
  const [request, setRequest] = useState<string | null>(waiting);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const job = useJobRequest(request);
  const router = useRouter();
  const finished = job.state === "done" || job.state === "failed";
  useEffect(() => {
    if (!finished) return;
    setRequest(null);
    router.refresh();
  }, [finished, router]);

  if (request && job.state !== "done" && job.state !== "failed") {
    return (
      <div className="w-full sm:w-72">
        <JobProgressPanel job={job.state === "idle" ? { state: "waiting", status: "queued", retrying: false } : job} title="Sending the test to you" stages={["Sending the test to you"]} compact />
      </div>
    );
  }
  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <Button
        size="sm"
        variant={again ? "secondary" : "primary"}
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await sendCampaignTest(slug, id);
            if ("error" in r) setError(r.error);
            else setRequest(r.request);
          })
        }
      >
        {pending ? "Starting…" : again ? "Send another test" : "Send a test to me"}
      </Button>
      {error ? (
        <p role="alert" className="max-w-[40ch] text-right text-meta text-red">
          {error}
        </p>
      ) : null}
    </div>
  );
}
