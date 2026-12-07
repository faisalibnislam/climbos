"use client";

import { useTransition } from "react";
import { AutoText } from "@/components/autosave";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { runDomainChecks, runPlacementTest, saveTrackingHost, type DeliverabilityResult } from "@/app/outreach-deliverability-actions";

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

/** The sending domain's own link-tracking subdomain, autosaved. */
export function TrackingHostField({ slug, domain, initial, target, disabled }: { slug: string; domain: string; initial: string; target: string; disabled: boolean }) {
  return (
    <AutoText
      label="Tracking domain"
      initial={initial}
      placeholder={`track.${domain}`}
      maxLength={253}
      disabled={disabled}
      hint={`Optional. Point a CNAME at ${target}; links use it once the daily check passes.`}
      validate={(v) => {
        const h = v.trim().toLowerCase().replace(/\.$/, "");
        if (!h) return null;
        return h.endsWith(`.${domain}`) && /^[a-z0-9.-]+$/.test(h) ? null : `Use a subdomain of ${domain}, like track.${domain}.`;
      }}
      save={(v) => saveTrackingHost(slug, domain, v)}
    />
  );
}
