// Small SQL helpers the tasks share. Service-role queries always filter by
// workspace_id (the plan's tenancy rule for code that bypasses RLS).

import type { Queryable } from "./db";

export type JobKind = "lead_search" | "site_audit" | "google_sync" | "enrich_company" | "bulk_enrich" | "openoutreach_sync" | "leads_import" | "rescore_companies" | "commerce_sync" | "livoform_import" | "funding_search" | "playbook_run" | "outreach_domain_check" | "outreach_placement_test" | "outreach_personalise" | "topic_rebuild" | "infra_check" | "enrich_now" | "intent_check_now" | "company_profile" | "profile_suggest" | "profile_rerank";

export type JobRequest = {
  id: string;
  workspaceId: string;
  kind: JobKind;
  payload: Record<string, unknown>;
  requestedBy: string | null;
  status: "queued" | "running" | "done" | "failed";
};

export async function loadRequest(q: Queryable, id: string, workspaceId: string, kind: JobKind): Promise<JobRequest | null> {
  const { rows } = await q.query<{
    id: string;
    workspace_id: string;
    kind: JobKind;
    payload: Record<string, unknown>;
    requested_by: string | null;
    status: JobRequest["status"];
  }>(
    "select id, workspace_id, kind, payload, requested_by, status from public.job_requests where id = $1 and workspace_id = $2 and kind = $3",
    [id, workspaceId, kind],
  );
  const r = rows[0];
  return r
    ? { id: r.id, workspaceId: r.workspace_id, kind: r.kind, payload: r.payload ?? {}, requestedBy: r.requested_by, status: r.status }
    : null;
}

/** Marks a request running. False if it is already finished (or gone). */
export async function markRunning(q: Queryable, id: string, workspaceId: string): Promise<boolean> {
  const { rows } = await q.query(
    `update public.job_requests set status = 'running', attempts = attempts + 1,
       started_at = coalesce(started_at, now()), updated_at = now()
     where id = $1 and workspace_id = $2 and status in ('queued', 'running') returning id`,
    [id, workspaceId],
  );
  return rows.length > 0;
}

export async function markDone(q: Queryable, id: string, workspaceId: string, result: unknown): Promise<void> {
  await q.query(
    `update public.job_requests set status = 'done', result = $3::jsonb, error = null,
       finished_at = now(), updated_at = now()
     where id = $1 and workspace_id = $2`,
    [id, workspaceId, JSON.stringify(result ?? null)],
  );
}

/** final = no retries left: the request is failed; otherwise it waits for the retry. */
export async function markFailed(q: Queryable, id: string, workspaceId: string, message: string, final: boolean): Promise<void> {
  await q.query(
    `update public.job_requests set status = $3, error = left($4, 1000),
       finished_at = case when $3 = 'failed' then now() else null end, updated_at = now()
     where id = $1 and workspace_id = $2`,
    [id, workspaceId, final ? "failed" : "queued", message],
  );
}

export async function getCache<T = unknown>(q: Queryable, key: string): Promise<T | null> {
  const { rows } = await q.query<{ value: T }>(
    "select value from public.worker_cache where key = $1 and expires_at > now()",
    [key],
  );
  return rows[0]?.value ?? null;
}

export async function setCache(q: Queryable, key: string, value: unknown, ttlMs: number): Promise<void> {
  await q.query(
    `insert into public.worker_cache (key, value, expires_at)
     values ($1, $2::jsonb, now() + make_interval(secs => $3))
     on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at, created_at = now()`,
    [key, JSON.stringify(value), Math.round(ttlMs / 1000)],
  );
}
