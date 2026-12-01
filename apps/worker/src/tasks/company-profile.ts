// company_profile (job request; feat/ai-profiles): the company profile from its
// website. Payload { company_id, force?, trigger? }. Queued by enrichment when
// the profile is stale, and by Refresh profile on the company page (force).
// Progress shows on the page; Cancel (cancel_profile_request()) stops it
// before its next step and nothing is written.

import { Cancelled } from "@climbos/leads/profile";
import { isUuid, type Database } from "../db";
import { cancelWatcher, runCompanyProfile } from "../profiles";
import { PermanentError, runRequest, type JobContext } from "./context";

export type CompanyProfileDeps = { db: Database; fetch?: typeof fetch; now?: () => Date };

export function makeCompanyProfile(deps: CompanyProfileDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "company_profile", payload, ctx, async (request, progress) => {
      const id = String(request.payload.company_id ?? "");
      if (!isUuid(id)) throw new PermanentError("Pick a company.");
      const cancel = cancelWatcher(deps.db, request.id, request.workspaceId, ctx.signal);
      try {
        const r = await runCompanyProfile(deps.db, request.workspaceId, id, {
          force: request.payload.force === true,
          signal: cancel.signal,
          onProgress: (u) => {
            progress.report(u);
            void cancel.check();
          },
          ...(deps.fetch ? { fetch: deps.fetch } : {}),
          ...(deps.now ? { now: deps.now } : {}),
        });
        return r;
      } catch (e) {
        if (e instanceof Cancelled || cancel.signal.aborted) return { cancelled: true, message: "Cancelled. Nothing was changed." };
        throw new PermanentError(e instanceof Error ? e.message : "The profile couldn't be read.");
      } finally {
        cancel.stop();
      }
    });
}
