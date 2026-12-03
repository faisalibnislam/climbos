"use server";

// Technology on Leads › Companies and a company's Infrastructure tab: the known
// technologies for the filters' autocomplete (tech_names, members), and Check
// now (the infra_check job: the home page, the TLS certificate and the http://
// redirect, run by the worker). Row-level security and the database's checks
// are the guard.

import { createClient } from "@/lib/supabase/server";
import type { JobFormState } from "@/lib/use-job-form";
import { workspaceBySlug } from "@/lib/workspaces";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TechName = { name: string; companies: number };

/** Technologies the workspace's companies use now, most used first (at most 1,000). */
export async function techNames(slug: string): Promise<{ names: TechName[] } | { error: string }> {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." };
  const { data, error } = await (await createClient()).rpc("tech_names", { ws: ws.id, lim: 1000 });
  if (error) return { error: "We couldn't load the technologies. Try again." };
  return { names: ((data ?? []) as { name: string; companies: number | string }[]).map((r) => ({ name: r.name, companies: Number(r.companies) })) };
}

/** Check now: queues the infrastructure check for one company. */
export async function checkInfra(_: JobFormState, fd: FormData): Promise<JobFormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Only people on the team can start checks." };
  const company = String(fd.get("company_id") ?? "");
  if (!UUID.test(company)) return { error: "Pick a company to check." };
  const { data, error } = await (await createClient()).rpc("enqueue_job", { ws: ws.id, kind: "infra_check", payload: { company_id: company } });
  if (error || !data) return { error: "We couldn't start the check. Try again." };
  return { requestId: String(data), ok: "Checking…" };
}
