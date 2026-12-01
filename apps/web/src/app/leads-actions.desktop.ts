// Desktop twin of leads-actions.ts (docs/stage4-conversion.md, "Actions").
// Same names, arguments and answers as the server actions. Database writes go
// through the signed-in person's client (row-level security, as on the
// server); work that reads other websites goes to the background job queue
// (the engine's worker runs it), never the window.
import { refresh } from "next/cache";
import { domainOf, httpUrl } from "@/lib/leads-input";
import { createClient, currentUser } from "@/lib/supabase/server";
import type { JobFormState } from "@/lib/use-job-form";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

async function editableWorkspace(slug: string) {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." as const };
  if (ws.role === "viewer") return { error: "Viewers can't change leads. Ask an owner or editor." as const };
  return { ws };
}

export async function addCompany(_: FormState, fd: FormData): Promise<FormState> {
  const r = await editableWorkspace(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const name = String(fd.get("name") ?? "").trim().slice(0, 200);
  const typed = String(fd.get("website") ?? "").trim().slice(0, 300);
  if (!name) return { error: "Enter the company name." };
  const website = typed ? httpUrl(/^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`, 300) : null;
  if (typed && !website) return { error: "Enter a website like acme.com or https://acme.com." };
  const user = await currentUser();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("companies")
    .insert({ workspace_id: r.ws.id, name, website, domain: domainOf(website), created_by: user?.id })
    .select("id")
    .single();
  if (error) return { error: error.code === "23505" ? "That company is already in your leads." : "We couldn't add the company." };
  refresh();
  return { ok: `Added ${name}`, link: `/app/${r.ws.slug}/leads/companies/${data.id}` };
}

/** Enrichment reads the company's website: always a background job here (the server could also run it inline). */
export async function enrichCompany(_: JobFormState, fd: FormData): Promise<JobFormState> {
  const r = await editableWorkspace(String(fd.get("slug") ?? ""));
  if ("error" in r) return { error: r.error };
  const id = String(fd.get("id") ?? "");
  const supabase = await createClient();
  const { data: requestId, error } = await supabase.rpc("enqueue_job", { ws: r.ws.id, kind: "enrich_company", payload: { company_id: id } });
  if (error || !requestId) {
    return { error: error?.code === "P0001" ? "Too many background jobs this hour. Try again later." : "We couldn't start enrichment. Try again." };
  }
  return { requestId: String(requestId), ok: "Finding people and emails…" };
}
