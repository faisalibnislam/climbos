// @/lib/supabase/client in the desktop bundle: the same client as every page (db()), so client
// components that subscribe to realtime get the window's channel-less client and poll instead.
import type { SupabaseClient } from "@supabase/supabase-js";
import { db } from "./client";

export function createClient(): SupabaseClient {
  return db();
}
