import "server-only";
import { cache } from "react";
import { platformSettings } from "@/lib/platform-cache";
import { customerSending, type SendingLike } from "./outreach-sending";

// Owner decision (2026-11-29): climbOS managed outreach sending is off. Customers
// send from their own Gmail or Outlook. The platform setting
// outreach_managed_enabled (true/false) turns it back on; when it is missing or
// can't be read, managed sending stays off.

// Read through the platform cache (lib/platform-cache.ts): no database read per request.
export const managedOutreachEnabled = cache(async (): Promise<boolean> => {
  const value = (await platformSettings()).outreach_managed_enabled;
  return value === true || value === "true";
});

/** The workspace's sending state as customers should see it. */
export async function visibleSending<T extends SendingLike>(s: T): Promise<T> {
  return customerSending(s, await managedOutreachEnabled());
}
