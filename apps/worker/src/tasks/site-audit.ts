// site_audit: crawls the site, checks PageSpeed, builds and checks the
// growth plan, and stores it. Payload (on the job request): { audit_id },
// from public.start_site_audit(), which the web app calls first.
//
// Results are stored with public.finish_site_audit() as the user who asked,
// so the database checks they can still edit the workspace and the audit log
// names them. Failures are written directly with the service role, so an
// audit never stays "running" even if that user lost access meanwhile.

import { planProfileFields } from "@climbos/leads/business-profile";
import { buildPlan, validatePlan, type BusinessModel, type BusinessProfile } from "@climbos/plan";
import type { PageSpeed, SiteAudit } from "@climbos/seo";
import { isUuid, type Database } from "../db";
import { PermanentError, runRequest, type JobContext } from "./context";

export type SiteAuditDeps = {
  db: Database;
  audit: (url: string, onPage?: (info: { url: string; pages: number; maxPages: number }) => void) => Promise<SiteAudit>;
  /** PageSpeed is optional: a failure here never fails the audit. */
  speed: (url: string) => Promise<PageSpeed | null>;
};

type ProfileRow = {
  website_url: string | null;
  business_model: BusinessModel | null;
  offerings: string | null;
  customers: string | null;
  locations: string[] | null;
  channels: string[] | null;
  goal: string | null;
  /** The v2 business profile (planProfileFields reads it first). */
  profile?: unknown;
};

export function makeSiteAudit(deps: SiteAuditDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "site_audit", payload, ctx, async (request, progress) => {
      const auditId = request.payload.audit_id;
      if (!isUuid(auditId)) throw new PermanentError("audit_id is required.");
      const userId = request.requestedBy;
      if (!userId) throw new PermanentError("The person who asked for this audit no longer exists.");
      const ws = request.workspaceId;

      const { audit, profile } = await deps.db.asService(async (q) => {
        const a = await q.query<{ url: string; status: string }>(
          "select url, status from public.site_audits where id = $1 and workspace_id = $2",
          [auditId, ws],
        );
        const p = await q.query<ProfileRow>(
          `select website_url, business_model, offerings, customers, locations, channels, goal, profile
           from public.business_profiles where workspace_id = $1`,
          [ws],
        );
        return { audit: a.rows[0], profile: p.rows[0] };
      });
      if (!audit) throw new PermanentError("Audit not found.");
      if (audit.status !== "running") return { auditId, skipped: "already finished" };

      try {
        const host = (() => { try { return new URL(audit.url).hostname.replace(/^www\./, ""); } catch { return "your website"; } })();
        progress.report({ stage: `Reading ${host}`, detail: "the home page first", percent: 3 });
        const [site, speed] = await Promise.all([
          deps.audit(audit.url, ({ pages, maxPages }) =>
            progress.report({ stage: `Reading ${host}`, detail: `page ${pages} of up to ${maxPages}`, percent: 5 + Math.min(70, (pages / maxPages) * 70) }),
          ),
          deps.speed(audit.url).catch(() => null),
        ]);
        progress.report({ stage: "Building your plan", detail: `${site.pages.length} pages read, ${site.issues.length} things to check`, percent: 82 });
        const businessProfile: BusinessProfile = {
          websiteUrl: profile?.website_url ?? audit.url,
          businessModel: profile?.business_model ?? null,
          // The same profile as the suggestions: v2 first, the first profile's text where it's empty.
          ...planProfileFields(profile),
          channels: profile?.channels ?? [],
          goal: profile?.goal ?? null,
        };
        const plan = buildPlan({ audit: site, profile: businessProfile, pageSpeed: speed });
        const check = validatePlan(plan, site, { pageSpeed: speed, profile: businessProfile });
        if (!check.ok) throw new Error(`Plan failed its evidence check: ${check.problems.join("; ")}`);
        progress.report({ stage: "Saving your plan", detail: `${plan.items.length} items`, percent: 94 });

        const result = {
          score: site.stats.score,
          stats: site.stats,
          pagespeed: speed,
          issues: site.issues,
          pages: site.pages.slice(0, 200),
          plan: { summary: plan.summary, items: plan.items },
        };
        await deps.db.asUser(userId, (q) =>
          q.query("select public.finish_site_audit($1, $2::jsonb)", [auditId, JSON.stringify(result)]),
        );
        return { auditId, score: site.stats.score, planItems: plan.items.length };
      } catch (e) {
        const message = e instanceof Error ? e.message : "Unknown error";
        await deps.db.asService((q) =>
          q.query(
            `update public.site_audits set status = 'failed', error = left($3, 500), finished_at = now()
             where id = $1 and workspace_id = $2 and status = 'running'`,
            [auditId, ws, message],
          ),
        );
        // The audit row is closed, so a retry couldn't store anything.
        throw new PermanentError(message);
      }
    });
}
