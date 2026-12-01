"use server";

import { planProfileFields } from "@climbos/leads/business-profile";
import { refresh } from "next/cache";
import { after } from "next/server";
import { auditSite, normaliseSiteUrl, pageSpeed } from "@climbos/seo";
import { buildPlan, validatePlan, type BusinessProfile } from "@climbos/plan";
import { INLINE_CRAWL_BUDGET_MS, INLINE_PAGESPEED_TIMEOUT_MS } from "@/lib/audit-limits";
import { workerEnabled } from "@/lib/jobs";
import { deliverPendingPush, pushConfigured } from "@/lib/push";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";
import { userMessage } from "@/lib/db-errors";

/** requestId is set when the audit was handed to the worker; the form follows it. */
export type AuditState = (NonNullable<FormState> & { requestId?: string }) | undefined;

/**
 * Slice 1: crawl the site, check speed, build the ranked plan and store it.
 * Runs as the signed-in editor; the database functions enforce who may do it.
 * With WORKER_ENABLED=true the worker does the crawl (site_audit job) and the
 * page refreshes when it is done; otherwise it runs here, inline.
 */
export async function runAudit(_: AuditState, fd: FormData): Promise<AuditState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Viewers can't run audits. Ask an owner or editor." };

  const url = normaliseSiteUrl(String(fd.get("url") ?? ""));
  if (!url) return { error: "Enter a public website address, like acme.com." };

  const supabase = await createClient();
  const { data: auditId, error: startError } = await supabase.rpc("start_site_audit", { ws: ws.id, site_url: url });
  if (startError || !auditId) return { error: userMessage(startError, "We couldn't start the audit.") };

  if (workerEnabled()) {
    const { data: requestId, error } = await supabase.rpc("enqueue_job", {
      ws: ws.id,
      kind: "site_audit",
      payload: { audit_id: auditId },
    });
    if (error || !requestId) {
      await supabase.rpc("fail_site_audit", { audit_id: auditId, message: "We couldn't start the audit. Please try again." });
      refresh();
      return { error: userMessage(error, "We couldn't start the audit.") };
    }
    refresh();
    return { ok: "Audit started.", requestId: String(requestId) };
  }

  // Inline: the audit's finished or failed notification also goes out by push, when push is set up.
  if (pushConfigured()) after(() => deliverPendingPush().catch(() => 0));

  try {
    const [audit, speed, profileRow] = await Promise.all([
      auditSite(url, { maxPages: 30, timeBudgetMs: INLINE_CRAWL_BUDGET_MS }),
      // Capped well under the function's limit (lib/audit-limits.ts): a slow PageSpeed run is dropped, not waited for.
      pageSpeed(url, { strategy: "mobile", apiKey: process.env.PAGESPEED_API_KEY, timeoutMs: INLINE_PAGESPEED_TIMEOUT_MS }).catch(() => null),
      supabase
        .from("business_profiles")
        .select("website_url, business_model, offerings, customers, locations, channels, goal, profile")
        .eq("workspace_id", ws.id)
        .maybeSingle(),
    ]);
    const p = profileRow.data;
    const profile: BusinessProfile = {
      websiteUrl: p?.website_url ?? url,
      businessModel: p?.business_model ?? null,
      // The same profile as the suggestions: v2 first, the first profile's text where it's empty.
      ...planProfileFields(p),
      channels: p?.channels ?? [],
      goal: p?.goal ?? null,
    };
    const plan = buildPlan({ audit, profile, pageSpeed: speed });
    const check = validatePlan(plan, audit, { pageSpeed: speed, profile });
    if (!check.ok) throw new Error(`Plan failed its evidence check: ${check.problems.join("; ")}`);

    const { error } = await supabase.rpc("finish_site_audit", {
      audit_id: auditId,
      result: {
        score: audit.stats.score,
        stats: audit.stats,
        pagespeed: speed,
        issues: audit.issues,
        pages: audit.pages.slice(0, 200),
        plan: { summary: plan.summary, items: plan.items },
      },
    });
    if (error) throw new Error(error.message);
    refresh();
    return { ok: "Audit finished." };
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    await supabase.rpc("fail_site_audit", { audit_id: auditId, message });
    refresh();
    return { error: "The audit didn't finish. The site may be blocking crawlers or responding slowly. Please try again." };
  }
}

/** Add to my list, Mark done, Not now and Restore on a plan item. The page shows the change at once (useOptimistic) and rolls back on an error. */
export async function setPlanItemStatus(_: FormState, fd: FormData): Promise<FormState> {
  const status = String(fd.get("status") ?? "");
  if (!["suggested", "accepted", "dismissed", "done"].includes(status)) return { error: "That isn't a plan status." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_plan_item_status", { item_id: String(fd.get("id") ?? ""), new_status: status });
  if (error) return { error: userMessage(error, "We couldn't change this item. Try again.") };
  refresh();
  return { ok: "Saved." };
}
