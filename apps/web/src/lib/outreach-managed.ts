import "server-only";
import { cache } from "react";
import { platformSettings } from "@/lib/platform-cache";
import { customerSending, type SendingLike } from "./outreach-sending";

// climbOS managed outreach sending is on (owner, 2026-12-01: the legal review
// is done and approved). Workspaces add climbOS sending mailboxes beside their
// own Gmail or Outlook (docs/outreach.md "Managed sending"). The platform
// setting outreach_managed_enabled (true/false) lets staff switch it off; when
// it is missing it counts as on, as in the database's outreach_managed_enabled().

// Read through the platform cache (lib/platform-cache.ts): no database read per request.
export const managedOutreachEnabled = cache(async (): Promise<boolean> => {
  const value = (await platformSettings()).outreach_managed_enabled;
  return value !== false && value !== "false";
});

/** The workspace's sending state as customers should see it. */
export async function visibleSending<T extends SendingLike>(s: T): Promise<T> {
  return customerSending(s, await managedOutreachEnabled());
}
