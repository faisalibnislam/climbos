// google_sync: placeholder. The web app syncs Search Console and Analytics
// inline today (apps/web, "Measure").
//
// TODO(worker): move the sync here. Inputs, on the job request:
//   payload.connection_id  the connections row (workspace-scoped) to sync
//   payload.since          optional ISO date; default: the day after the last stored fact
// It will need CONNECTIONS_KEY (to unseal the stored Google tokens),
// GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (to refresh them), and should
// write daily facts in chunks of days, one job per chunk, with retries.

import type { Database } from "../db";
import { PermanentError, runRequest, type JobContext } from "./context";

export function makeGoogleSync(deps: { db: Database }) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "google_sync", payload, ctx, async () => {
      throw new PermanentError("Google sync doesn't run on the worker yet; the web app syncs inline.");
    });
}
