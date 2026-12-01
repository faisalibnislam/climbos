// company_profile (job request; feat/ai-profiles): company profiles from their
// websites. Payload { company_id, force? } (Refresh profile on the company
// page: reads the site even when fresh) or { company_ids } (the background run
// enrichment and the weekly watch add stale companies to, at most
// PROFILE_BATCH). Progress shows on the page; Cancel (cancel_profile_request())
// stops it before its next step or company; nothing half-done is written.

import { Cancelled } from "@climbos/leads/profile";
import { isUuid, type Database } from "../db";
import { cancelWatcher, PROFILE_BATCH, runCompanyProfile } from "../profiles";
import { PermanentError, runRequest, type JobContext } from "./context";

export type CompanyProfileDeps = { db: Database; fetch?: typeof fetch; now?: () => Date };

export function makeCompanyProfile(deps: CompanyProfileDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "company_profile", payload, ctx, async (request, progress) => {
      const p = request.payload;
      const list = Array.isArray(p.company_ids) ? [...new Set(p.company_ids.map(String).filter(isUuid))].slice(0, PROFILE_BATCH) : [];
      const ids = list.length ? list : isUuid(String(p.company_id ?? "")) ? [String(p.company_id)] : [];
      if (!ids.length) throw new PermanentError("Pick a company.");
      const cancel = cancelWatcher(deps.db, request.id, request.workspaceId, ctx.signal);
      const done: { company_id: string; fields?: number; skipped?: string; error?: string }[] = [];
      try {
        for (const [i, id] of ids.entries()) {
          if (await cancel.check()) break;
          try {
            const r = await runCompanyProfile(deps.db, request.workspaceId, id, {
              force: p.force === true,
              signal: cancel.signal,
              onProgress: (u) => {
                progress.report(ids.length > 1 ? { ...u, detail: `company ${i + 1} of ${ids.length}${u.detail ? `, ${u.detail}` : ""}`, percent: ((i + (u.percent ?? 0) / 100) / ids.length) * 100 } : u);
                void cancel.check();
              },
              ...(deps.fetch ? { fetch: deps.fetch } : {}),
              ...(deps.now ? { now: deps.now } : {}),
            });
            done.push({ company_id: id, fields: r.fields, ...(r.skipped ? { skipped: r.skipped } : {}) });
            if (ids.length === 1) return r;
          } catch (e) {
            if (e instanceof Cancelled || cancel.signal.aborted) break;
            if (ids.length === 1) throw new PermanentError(e instanceof Error ? e.message : "The profile couldn't be read.");
            done.push({ company_id: id, error: e instanceof Error ? e.message.slice(0, 200) : "failed" });
          }
        }
        if (cancel.signal.aborted) return { cancelled: true, companies: done, message: done.length ? `Cancelled after ${done.length} of ${ids.length}. Nothing half-done was changed.` : "Cancelled. Nothing was changed." };
        const read = done.filter((d) => d.fields !== undefined).length;
        return { companies: done, message: `Profiles for ${read} of ${ids.length} companies.` };
      } finally {
        cancel.stop();
      }
    });
}
