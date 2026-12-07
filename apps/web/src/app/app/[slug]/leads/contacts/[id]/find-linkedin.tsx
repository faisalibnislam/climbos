"use client";

// "Find LinkedIn" on a lead with no LinkedIn profile (docs/gaps-2026-12.md G17: link lookup only). The Mac looks in
// the Directory (the same email) and, for an Owner or Admin, in web search results; climbOS never opens LinkedIn.
// A confident match is saved at once; a weaker one is shown with "Use this". Waits over 0.5 s show a bar and what
// is happening (the owner's rule).

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui";
import { CopyValue } from "@/components/ui/copy-value";
import { ProgressBar } from "@/components/progress";
import { createClient } from "@/lib/supabase/client";
import { useSlow } from "@/lib/use-slow";

export type LinkedInAnswer = {
  saved?: string;
  source?: string;
  possible?: { url: string; title: string; confidence: number };
  searched: boolean;
  message: string;
};

export function FindLinkedIn({ workspaceId, contactId }: { workspaceId: string; contactId: string }) {
  const router = useRouter();
  const [answer, setAnswer] = useState<LinkedInAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState("Looking in the Directory and web search results");
  const [pending, start] = useTransition();
  const slow = useSlow(pending);

  const run = (args: Record<string, unknown>, label: string) => {
    setError(null);
    setStep(label);
    start(async () => {
      const { data, error } = await createClient().rpc("climbos_linkedin_lookup", { ws: workspaceId, contact_id: contactId, ...args });
      if (error) {
        setError(error.message);
        return;
      }
      const a = data as LinkedInAnswer;
      setAnswer(a);
      if (a.saved) router.refresh();
    });
  };

  return (
    <span className="flex min-w-0 flex-col gap-1.5">
      <span className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" pending={pending} onClick={() => run({}, "Looking in the Directory and web search results")}>
          Find LinkedIn
        </Button>
        {answer && !pending ? <span className="text-meta text-fg-2">{answer.message}</span> : null}
        {error && !pending ? (
          <span role="alert" className="text-meta text-red">
            {error}
          </span>
        ) : null}
      </span>
      {pending && slow ? (
        <span role="status" aria-live="polite" className="flex flex-col gap-1">
          <ProgressBar label={step} />
          <span className="text-meta text-fg-2">{step}…</span>
        </span>
      ) : null}
      {answer?.possible && !answer.saved && !pending ? (
        <span className="flex min-w-0 flex-col gap-1">
          <CopyValue value={answer.possible.url} label="LinkedIn address" open={answer.possible.url}>
            <span className="min-w-0 [overflow-wrap:anywhere]">{answer.possible.url.replace(/^https?:\/\/(www\.)?/, "")}</span>
          </CopyValue>
          <span className="truncate text-meta text-fg-2">{answer.possible.title}</span>
          <span>
            <Button variant="secondary" size="sm" onClick={() => run({ save_url: answer.possible?.url }, "Saving the LinkedIn profile")}>
              Use this
            </Button>
          </span>
        </span>
      ) : null}
    </span>
  );
}
