// Check now on a company's Infrastructure tab (job request infra_check): the
// home page (robots.txt first), the TLS certificate and the http:// redirect,
// subdomains from the stored readings, then the signals. The weekly watch does
// the same for the companies it follows (watch-signals.ts).

import { readHome } from "@climbos/leads/infra";
import type { Database } from "../db";
import { readInfra, recordInfra, type HomeAnswer, type InfraDeps } from "../infra";
import { insertSignals, loadIntentContext } from "../intent";
import { PermanentError, runRequest, type JobContext } from "./context";

export type InfraCheckDeps = { db: Database; home?: (website: string) => Promise<HomeAnswer | null>; infra?: InfraDeps };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function makeInfraCheck(deps: InfraCheckDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "infra_check", payload, ctx, async (request, progress) => {
      const id = String(request.payload.company_id ?? "");
      if (!UUID.test(id)) throw new PermanentError("Pick a company to check.");
      const c = await deps.db.asService(
        async (q) => (await q.query<{ website: string | null; domain: string | null }>("select website, domain from public.companies where id = $1 and workspace_id = $2", [id, request.workspaceId])).rows[0],
      );
      if (!c) throw new PermanentError("That company isn't in this workspace.");
      if (!c.website) throw new PermanentError("Add the company's website first.");
      progress.report({ stage: "Reading their home page", percent: 10 });
      const home = await (deps.home ?? ((w: string) => readHome(w)))(c.website);
      if (!home) throw new PermanentError("Their website didn't answer, or its robots.txt asks climbOS not to read it.");
      progress.report({ stage: "Checking the certificate and HTTPS", percent: 45 });
      const reading = await readInfra(home, deps.infra ?? {});
      progress.report({ stage: "Saving", percent: 85 });
      const signals = await deps.db.asService(async (q) => {
        const drafts = await recordInfra(q, { workspace_id: request.workspaceId, company_id: id, domain: c.domain, website: c.website! }, reading);
        const intent = await loadIntentContext(q, request.workspaceId);
        return insertSignals(q, { workspaceId: request.workspaceId, companyId: id }, drafts, intent.off);
      });
      return { https: reading.https, cdn: reading.cdn, certificate_expires: reading.tls?.valid_to ?? null, signals: signals.length };
    });
}
