import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { customerSending, type SendingLike } from "./outreach-sending";

// Owner decision (2026-11-29): climbOS managed outreach sending is off. Customers
// send from their own Gmail or Outlook. The platform setting
// outreach_managed_enabled (true/false) turns it back on; when it is missing or
// can't be read, managed sending stays off.

export const managedOutreachEnabled = cache(async (): Promise<boolean> => {
  const admin = createAdminClient();
  if (!admin) return false;
  const { data, error } = await admin.from("platform_settings").select("value").eq("key", "outreach_managed_enabled").maybeSingle();
  if (error || !data) return false;
  return data.value === true || data.value === "true";
});

/** The workspace's sending state as customers should see it. */
export async function visibleSending<T extends SendingLike>(s: T): Promise<T> {
  return customerSending(s, await managedOutreachEnabled());
}
