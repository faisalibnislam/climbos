// The journey send runner (@climbos/journeys) wired to Supabase with the
// service-role key, for the journey_tick task. Sending stays a dry run
// (receipts marked "skipped", nothing sent) unless RESEND_API_KEY and
// JOURNEYS_FROM_EMAIL are both set, exactly as in the web app.

import { createClient } from "@supabase/supabase-js";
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
  return async (now: Date): Promise<{ sent: number; summary: RunSummary }> => {
    const summary = await runJourneys({
      store,
      sender,
      unsubscribeSecret: config.unsubscribeSecret,
      appUrl: config.appUrl,
      fromEmail: config.fromEmail,
      now: () => now,
    });
    if (summary.claimed > 0 || summary.paused.length > 0) log.info("journey tick", { ...summary });
    return { sent: summary.sent, summary };
  };
}
