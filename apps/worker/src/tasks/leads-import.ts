// leads_import: a CSV import handed over by the web app (WORKER_ENABLED=true
// and a big file), so the page request isn't held open.
// Payload (on the job request): { batch_id }, a lead_import_batches row.
//
// Runs as the person who uploaded the file, so row-level security and
// import_leads()'s own checks (editors only, consent rules) apply exactly as
// they do in the web app. import_lead_batch() takes the batch out in the same
// transaction as the import, so a retry can't import a file twice.

import { isUuid, type Database } from "../db";
import { PermanentError, runRequest, type JobContext } from "./context";

export type LeadsImportDeps = { db: Database };

/** import_leads()'s result. consent_dropped: people the file said agreed, kept with no consent because the
 * uploader didn't confirm permission; free_mail_consumers: people with a free-mail address, saved as consumers. */
type ImportResult = {
  added: number;
  with_consent: number;
  consent_dropped: number;
  free_mail_consumers: number;
  skipped: { line: number; reason: string }[];
};

/** Errors the database raises on purpose (permissions, bad input, already run) or constraint failures: retrying won't help. */
export function isPermanentDbError(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === "string" && (code === "42501" || code === "22023" || code === "P0002" || code.startsWith("23"));
}

export function makeLeadsImport(deps: LeadsImportDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "leads_import", payload, ctx, async (request, progress) => {
      const batch = request.payload.batch_id;
      if (!isUuid(batch)) throw new PermanentError("batch_id is required.");
      if (!request.requestedBy) throw new PermanentError("This import has no owner.");
      let result: ImportResult | undefined;
      progress.report({ stage: "Importing your file", detail: "checking each row, skipping duplicates and do-not-contact addresses" });
      try {
        result = await deps.db.asUser(request.requestedBy, async (q) =>
          (await q.query<{ r: ImportResult }>("select public.import_lead_batch($1, $2) as r", [request.workspaceId, batch])).rows[0]?.r,
        );
      } catch (e) {
        if (!isPermanentDbError(e)) throw e;
        // The file holds people's details: don't keep it once it can't be imported.
        await deps.db.asService((q) => q.query("delete from public.lead_import_batches where id = $1 and workspace_id = $2", [batch, request.workspaceId]));
        throw new PermanentError(e instanceof Error ? e.message : "The import failed.");
      }
      if (!result) throw new PermanentError("The import didn't return a result.");
      ctx.log.info("leads import done", { added: result.added, skipped: result.skipped.length });
      // The full list is in lead_imports; the request keeps enough to show.
      return {
        added: result.added,
        with_consent: result.with_consent,
        consent_dropped: result.consent_dropped,
        free_mail_consumers: result.free_mail_consumers,
        skipped: result.skipped.slice(0, 200),
        skipped_total: result.skipped.length,
      };
    });
}
