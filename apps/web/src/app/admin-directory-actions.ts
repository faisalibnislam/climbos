"use server";

import { refresh } from "next/cache";
import { createClient, currentUser } from "@/lib/supabase/server";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import type { FormState } from "@/app/actions";
import { DIRECTORY_EXTRA_FIELDS, type DirectoryField } from "@climbos/leads/directory";

// Staff: climbOS Directory datasets, imports, enrichment and erasure. The
// database checks the caller is staff (an owner where needed) and audits each
// step. Files go from the browser straight to Storage with a signed upload
// link, never through these actions (Vercel caps action bodies at ~4.5 MB).

const BUCKET = "directory-imports";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READABLE = new Set(["42501", "P0001", "P0002", "22023", "23505", "23514"]);
const TARGETS = new Set(["full_name", "first_name", "last_name", "email", "company", "website", "domain", "title", "phone", "linkedin", "city", "state", "country", "extra", "ignore"]);
const MAX_UPLOAD_BYTES = 262_144_000;

const readable = (e: { code?: string; message: string }) => (e.code && READABLE.has(e.code) ? e.message : "That didn't work. Please try again.");
const text = (fd: FormData, key: string, max = 500) => String(fd.get(key) ?? "").trim().slice(0, max);

export type UploadTicket = { id: string; path: string; token: string } | { error: string };

/** Records the dataset and returns a one-time signed link for the browser to upload its file to. */
export async function createDatasetUpload(input: { name: string; source: string; licence: string; filename: string; bytes: number }): Promise<UploadTicket> {
  if (!(await currentUser())) return { error: "Sign in first." };
  const name = String(input?.name ?? "").trim().slice(0, 120);
  if (!name) return { error: "Give the dataset a name." };
  const bytes = Number(input?.bytes);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return { error: "The file is empty." };
  if (bytes > MAX_UPLOAD_BYTES) return { error: "Files can be at most 250 MB. Split it into parts." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_directory_create_dataset", {
    name_in: name,
    source_in: String(input?.source ?? "").slice(0, 2000) || null,
    licence_in: String(input?.licence ?? "").slice(0, 2000) || null,
    filename_in: String(input?.filename ?? "").slice(0, 200),
    bytes_in: bytes,
  });
  if (error) return { error: readable(error) };
  const d = data as { id: string; path: string };
  // The storage policy lets staff write only to this dataset's own path while it waits for its file.
  const { data: signed, error: signError } = await supabase.storage.from(BUCKET).createSignedUploadUrl(d.path);
  if (signError || !signed) return { error: "Storage didn't give an upload link. Check the directory-imports bucket exists." };
  return { id: d.id, path: d.path, token: signed.token };
}

/** After the upload: saves the column mapping and starts the worker's import. */
export async function startDatasetImport(input: { id: string; mapping: Record<string, string>; headers: string[]; keepBlocked: boolean }): Promise<{ ok?: string; error?: string }> {
  if (!(await currentUser())) return { error: "Sign in first." };
  if (!UUID.test(String(input?.id ?? ""))) return { error: "Dataset not found." };
  const mapping: Record<string, string> = {};
  for (const [k, v] of Object.entries(input?.mapping ?? {})) {
    // The database's import knows the original fields; the newer ones (industry, size, socials…) are kept as extra columns there.
    if (/^\d{1,4}$/.test(k) && TARGETS.has(v)) mapping[k] = v;
    else if (/^\d{1,4}$/.test(k) && DIRECTORY_EXTRA_FIELDS.has(v as DirectoryField)) mapping[k] = "extra";
  }
  const headers = (Array.isArray(input?.headers) ? input.headers : []).slice(0, 300).map((h) => String(h).slice(0, 100));
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_directory_start_import", {
    dataset_in: input.id,
    mapping_in: mapping,
    headers_in: headers,
    keep_blocked_in: input.keepBlocked !== false,
  });
  if (error) return { error: readable(error) };
  refresh();
  return { ok: "Uploaded. The import runs in the background; this page shows its progress." };
}

async function run(fn: string, args: Record<string, unknown>, ok: string): Promise<FormState> {
  if (!(await currentUser())) return { error: "Sign in first." };
  const supabase = await createClient();
  const { error } = await supabase.rpc(fn, args);
  if (error) return { error: readable(error) };
  refresh();
  return { ok };
}

export async function deleteDataset(_: FormState, fd: FormData): Promise<FormState> {
  const id = text(fd, "id", 60);
  if (!UUID.test(id)) return { error: "Dataset not found." };
  if (!(await currentUser())) return { error: "Sign in first." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_directory_delete_dataset", { dataset_in: id });
  if (error) return { error: readable(error) };
  const r = data as { file_path: string | null; people_removed: number; people_kept: number; job_id?: string | null; removed?: boolean };
  // Nothing of it in the directory (a failed or stopped import): the Mac app removes it at once.
  if (CLIMBOS_LOCAL && r.removed) {
    refresh();
    return { ok: "Deleted. Nothing of it was in the directory, so it went at once." };
  }
  // The Mac app deletes in the background (a job with its own progress bar).
  if (CLIMBOS_LOCAL && r.job_id) {
    refresh();
    return { ok: "Deleting in the background. Its progress shows under Recent jobs." };
  }
  if (r.file_path) await supabase.storage.from(BUCKET).remove([r.file_path]);
  refresh();
  return { ok: `Deleted. ${r.people_removed.toLocaleString("en-GB")} people removed; ${r.people_kept.toLocaleString("en-GB")} also in other datasets kept.` };
}

export async function eraseDirectoryPerson(_: FormState, fd: FormData): Promise<FormState> {
  const email = text(fd, "email", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter the person's email address." };
  if (!(await currentUser())) return { error: "Sign in first." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_directory_erase", { email_in: email });
  if (error) return { error: readable(error) };
  const removed = (data as { removed: number }).removed;
  refresh();
  return {
    ok: removed
      ? `Erased ${email} from the directory and added it to the platform suppression list.`
      : `${email} wasn't in the directory. It's on the platform suppression list now, so no import adds it.`,
  };
}

export async function startDirectoryEnrich(_: FormState, fd: FormData): Promise<FormState> {
  const dataset = text(fd, "dataset", 60);
  const maxPeople = Number(text(fd, "max_people", 8).replace(/[,\s]/g, ""));
  const budget = Number(text(fd, "linkedin_budget", 6).replace(/[,\s]/g, "") || "0");
  if (!Number.isInteger(maxPeople) || maxPeople < 1 || maxPeople > 250_000) return { error: "People to check: a whole number from 1 to 250,000." };
  if (!Number.isInteger(budget) || budget < 0 || budget > 10_000) return { error: "LinkedIn searches: a whole number from 0 to 10,000." };
  return run(
    "admin_directory_start_enrich",
    { dataset_in: UUID.test(dataset) ? dataset : null, max_people_in: maxPeople, linkedin_budget_in: budget, recheck_in: text(fd, "recheck", 5) === "on" },
    "Enrichment started. Progress shows below.",
  );
}

export async function stopDirectoryJob(_: FormState, fd: FormData): Promise<FormState> {
  const id = text(fd, "id", 60);
  if (!UUID.test(id)) return { error: "Job not found." };
  return run("admin_directory_stop_job", { job_in: id }, "Stopped.");
}

/** The Mac app: run a failed Directory job again (enrichment carries on after the last batch it saved). */
export async function retryDirectoryJob(_: FormState, fd: FormData): Promise<FormState> {
  const id = text(fd, "id", 60);
  if (!UUID.test(id)) return { error: "Job not found." };
  return run("climbos_directory_retry_job", { job_in: id }, "Queued again.");
}

/** Platform owners: turn the directory on or off, and the monthly limit per workspace (blank = none). */
export async function saveDirectorySettings(_: FormState, fd: FormData): Promise<FormState> {
  const enabled = text(fd, "enabled", 5) === "on";
  const raw = text(fd, "monthly_cap", 10).replace(/[,\s]/g, "");
  let cap: number | null = null;
  if (raw) {
    if (!/^\d+$/.test(raw) || Number(raw) > 100_000_000) return { error: "The monthly limit is a whole number, or blank for no limit." };
    cap = Number(raw);
  }
  return run("admin_directory_save_settings", { enabled_in: enabled, monthly_cap_in: cap }, "Saved.");
}
