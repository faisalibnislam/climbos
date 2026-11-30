import "server-only";
import { cache } from "react";
import { NO_SENDER, SENDER_COLUMNS, type SenderDefaults } from "@/lib/business-profile";
import { createClient } from "@/lib/supabase/server";

/**
 * The workspace's sender name, postal address and time zone. The journey
 * page and the SenderDetailsPrompt on it share one query (React `cache`,
 * keyed on the workspace id). Server only: lib/business-profile stays safe
 * for client components.
 */
export const senderDefaults = cache(async (workspaceId: string): Promise<SenderDefaults> => {
  const supabase = await createClient();
  const { data, error } = await supabase.from("business_profiles").select(SENDER_COLUMNS).eq("workspace_id", workspaceId).maybeSingle();
  if (error || !data) return NO_SENDER;
  return data as SenderDefaults;
});
