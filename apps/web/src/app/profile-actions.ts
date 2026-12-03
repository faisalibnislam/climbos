"use server";

// Company profile actions (feat/ai-profiles): Refresh profile queues the
// company_profile job (the worker reads the site and builds the profile, with
// progress on the page); Cancel stops it before its next step. Row-level
// security and the database's checks are the guard.

import { createClient } from "@/lib/supabase/server";
import type { JobFormState } from "@/lib/use-job-form";
import { workspaceBySlug } from "@/lib/workspaces";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Refresh profile: reads the company's website again, even when the profile is fresh. */
export async function refreshProfile(_: JobFormState, fd: FormData): Promise<JobFormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Only people on the team can start this." };
  const company = String(fd.get("company_id") ?? "");
  if (!UUID.test(company)) return { error: "Pick a company." };
  const { data, error } = await (await createClient()).rpc("enqueue_job", { ws: ws.id, kind: "company_profile", payload: { company_id: company, force: true } });
  if (error || !data) return { error: "We couldn't start reading their website. Try again." };
  return { requestId: String(data), ok: "Reading their website…" };
}

/** Cancel: a queued run ends now; a running one stops before its next step and changes nothing. */
export async function cancelProfile(requestId: string): Promise<{ ok?: string; error?: string }> {
  if (!UUID.test(requestId)) return { error: "That run wasn't found." };
  const { error } = await (await createClient()).rpc("cancel_profile_request", { request: requestId });
  if (error) return { error: "We couldn't cancel it. Try again." };
  return { ok: "Cancelling…" };
}
