"use client";

import { useTransition } from "react";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { runDomainChecks, runPlacementTest, type DeliverabilityResult } from "@/app/outreach-deliverability-actions";

function useAction() {
  const [pending, start] = useTransition();
  const go = (f: () => Promise<DeliverabilityResult>) =>
    start(async () => {
      const r = await f();
      if (r.error) toast(r.error, { tone: "error" });
      else if (r.ok) toast(r.ok);
    });
  return { pending, go };
}

export function DomainCheckButton({ slug }: { slug: string }) {
  const { pending, go } = useAction();
  return (
    <Button variant="secondary" size="sm" pending={pending} onClick={() => go(() => runDomainChecks(slug))}>
      Check now
    </Button>
  );
}

export function PlacementButton({ slug, mailbox }: { slug: string; mailbox: string }) {
  const { pending, go } = useAction();
  return (
    <Button variant="ghost" size="sm" pending={pending} onClick={() => go(() => runPlacementTest(slug, mailbox))}>
      Run a test
    </Button>
  );
}
