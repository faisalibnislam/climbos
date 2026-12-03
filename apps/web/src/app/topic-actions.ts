"use server";

// Topic groups and look-alikes (docs/mac-architecture-plan.md stage 2c item 12):
// Regroup now (the topic_rebuild job on the Mac that runs the jobs), the
// "Similar to your customers" switch and the example customers. Owners and
// editors; the database checks it again.

import { refresh } from "next/cache";
import type { SaveResult } from "@/lib/autosave";
import { createClient } from "@/lib/supabase/server";
import type { JobFormState } from "@/lib/use-job-form";
import { workspaceBySlug } from "@/lib/workspaces";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function editable(slug: string): Promise<{ ws: { id: string } } | { error: string }> {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Only people on the team can change this." };
  return { ws };
}

/** Regroup now: embeds what's new, groups every company again and refreshes look-alikes, with progress. */
export async function regroupTopics(_: JobFormState, fd: FormData): Promise<JobFormState> {
  const r = await editable(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const { data, error } = await (await createClient()).rpc("enqueue_job", { ws: r.ws.id, kind: "topic_rebuild", payload: {} });
  if (error || !data) return { error: "We couldn't start grouping. Try again." };
  return { requestId: String(data), ok: "Grouping…" };
}

/** "Similar to your customers" in the fit score, on or off. Scores follow on the next run (within the hour). */
export async function setLookalikeOn(slug: string, on: boolean): Promise<SaveResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  const { error } = await (await createClient()).rpc("save_lookalike_settings", { ws: r.ws.id, enabled: on === true });
  if (error) return { error: "We couldn't save that. Try again." };
  refresh();
  return { ok: true };
}

/** Marks a company as an example customer for look-alikes, or not. */
export async function setExampleCustomer(slug: string, companyId: string, chosen: boolean): Promise<SaveResult> {
  const r = await editable(slug);
  if ("error" in r) return { error: r.error };
  if (!UUID.test(companyId)) return { error: "Company not found." };
  const { error } = await (await createClient()).rpc("set_lookalike_seed", { ws: r.ws.id, company: companyId, chosen: chosen === true });
  if (error) return { error: error.message?.includes("200") ? "At most 200 example customers." : "We couldn't save that. Try again." };
  return { ok: true };
}
