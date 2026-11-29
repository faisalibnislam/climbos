// The journey send runner (@climbos/journeys) wired to Supabase with the
// service-role key, for the journey_tick task. Sending stays a dry run
// (receipts marked "skipped", nothing sent) unless RESEND_API_KEY and
// JOURNEYS_FROM_EMAIL are both set, exactly as in the web app.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { defaultSender, runJourneys, supabaseRunnerStore, type RunSummary } from "@climbos/journeys";
import type { JourneysConfig } from "./config";
import type { Log } from "./log";

export function makeRunDue(config: JourneysConfig, log: Log, env: NodeJS.ProcessEnv = process.env) {
  const db = createClient(config.supabaseUrl, config.supabaseSecretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const store = supabaseRunnerStore(db);
  const sender = defaultSender(env);
  log.info("journey runner ready", { mode: sender.mode });
  return async (now: Date, signal?: AbortSignal): Promise<{ sent: number; summary: RunSummary }> => {
    const maxPerDay = await journeyDailyCap(db);
    const summary = await runJourneys({
      store,
      sender,
      ...(maxPerDay ? { limits: { maxPerDay } } : {}),
      unsubscribeSecret: config.unsubscribeSecret,
      appUrl: config.appUrl,
      fromEmail: config.fromEmail,
      now: () => now,
      shouldStop: () => signal?.aborted === true,
    });
    if (summary.claimed > 0 || summary.paused.length > 0) log.info("journey tick", { ...summary });
    return { sent: summary.sent, summary };
  };
}

/**
 * The platform's daily journey cap per workspace (platform_settings
 * journey_daily_cap, set by staff in the admin console), or null to keep the
 * runner's own default.
 */
async function journeyDailyCap(db: SupabaseClient): Promise<number | null> {
  const { data, error } = await db.rpc("platform_defaults");
  // Don't guess at the cap: a tick that can't read it waits for the next one.
  if (error) throw new Error(`Couldn't read the platform's journey cap: ${error.message}`);
  const cap = (data as { journey_daily_cap?: unknown } | null)?.journey_daily_cap;
  return typeof cap === "number" && Number.isInteger(cap) && cap > 0 ? cap : null;
}
