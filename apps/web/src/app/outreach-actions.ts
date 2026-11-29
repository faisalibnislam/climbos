"use server";

// Outreach through the workspace's private OpenOutreach copy: the bridge
// connection, outreach settings, and batches (build from a list, write the
// emails, ask the owner to approve, cancel). Sending itself only happens in the
// worker, and only for batches the owner approved.

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { bridgeTokenProblem, bridgeUrlProblem, missingCounts, stepsProblem, type OutreachStep, type OutreachVars } from "@climbos/leads/outreach";
import { workerEnabled } from "@/lib/jobs";
import { seal } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (fd: FormData, k: string, max = 10_000) => String(fd.get(k) ?? "").slice(0, max);

async function member(slug: string, need: "editor" | "owner") {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." as const };
  if (need === "owner" && ws.role !== "owner") return { error: "Only the workspace owner can change this." as const };
  if (need === "editor" && ws.role === "viewer") return { error: "Viewers can't change outreach. Ask an owner or editor." as const };
  return { ws };
}

// ---------- the bridge ----------

export async function saveBridge(_: FormState, fd: FormData): Promise<FormState> {
  const r = await member(str(fd, "slug", 100), "owner");
  if ("error" in r) return { error: r.error };
  const url = str(fd, "url", 300).trim().replace(/\/+$/, "");
  const token = str(fd, "token", 300).trim();
  const problem = bridgeUrlProblem(url) ?? bridgeTokenProblem(token);
  if (problem) return { error: problem };

  let sealed: string;
  try {
    sealed = seal(JSON.stringify({ url, token }));
  } catch (e) {
    console.error("[outreach] sealing failed", e instanceof Error ? e.message : e);
    return { error: "Connections aren't switched on for this copy of climbOS yet (CONNECTIONS_KEY)." };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_connection", {
    ws: r.ws.id,
    provider_in: "openoutreach",
    external_id_in: "bridge",
    label: new URL(url).hostname,
    scopes_in: ["send"],
    secret: sealed,
    settings_in: {},
  });
  if (error) {
    console.error("[outreach] save_connection failed", error.message);
    return { error: "We couldn't save the connection. Please try again." };
  }
  if (workerEnabled()) await supabase.rpc("enqueue_job", { ws: r.ws.id, kind: "openoutreach_sync", payload: {} });
  refresh();
  return { ok: workerEnabled() ? "Saved. Checking the bridge now." : "Saved. The background worker checks it once it runs." };
}

export async function disconnectBridge(fd: FormData): Promise<void> {
  const r = await member(str(fd, "slug", 100), "owner");
  if ("error" in r) return;
  const supabase = await createClient();
  await supabase.from("connections").delete().eq("workspace_id", r.ws.id).eq("provider", "openoutreach");
  refresh();
}

export async function checkBridge(_: FormState, fd: FormData): Promise<FormState> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return { error: r.error };
  if (!workerEnabled()) return { error: "The background worker isn't switched on (WORKER_ENABLED), and only it can reach the bridge." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("enqueue_job", { ws: r.ws.id, kind: "openoutreach_sync", payload: {} });
  if (error) return { error: error.message };
  return { ok: "Checking. Refresh in a minute to see the result." };
}

// ---------- settings ----------

export async function saveOutreachSettings(_: FormState, fd: FormData): Promise<FormState> {
  const r = await member(str(fd, "slug", 100), "owner");
  if ("error" in r) return { error: r.error };
  const limit = Number(str(fd, "daily_limit", 10));
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return { error: "Pick a daily limit from 1 to 100." };
  const sender = str(fd, "sender_name", 200).trim();
  const address = str(fd, "postal_address", 600).trim();
  if (sender.length > 120) return { error: "Keep the sender name under 120 characters." };
  if (address && (address.length < 5 || address.length > 500)) return { error: "Enter your full postal address." };
  const supabase = await createClient();
  const values = { daily_limit: limit, paused: fd.get("paused") === "on", sender_name: sender || null, postal_address: address || null };
  // Update, or insert the first time (an upsert would also need UPDATE on workspace_id).
  const updated = await supabase.from("outreach_settings").update(values).eq("workspace_id", r.ws.id).select("workspace_id");
  const { error } = updated.error || updated.data?.length ? updated : await supabase.from("outreach_settings").insert({ workspace_id: r.ws.id, ...values });
  if (error) {
    console.error("[outreach] settings", error.message);
    return { error: "We couldn't save the settings." };
  }
  refresh();
  return { ok: "Saved." };
}

// ---------- batches ----------

export async function createBatch(_: FormState, fd: FormData): Promise<FormState> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return { error: r.error };
  const list = str(fd, "list_id", 40);
  if (!UUID.test(list)) return { error: "Pick a lead list." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_outreach_batch", {
    ws: r.ws.id,
    name_in: str(fd, "name", 120).trim(),
    list_in: list,
    verified_only: fd.get("include_unverified") !== "on",
  });
  if (error || !data) return { error: error?.message ?? "We couldn't build the batch." };
  redirect(`/app/${r.ws.slug}/leads/outreach/${String(data)}`);
}

function stepsFrom(fd: FormData): OutreachStep[] {
  const steps: OutreachStep[] = [{ subject: str(fd, "subject_0", 200).trim(), body: str(fd, "body_0", 5000).replace(/\r\n/g, "\n").trim() }];
  for (const n of [1, 2]) {
    const body = str(fd, `body_${n}`, 5000).replace(/\r\n/g, "\n").trim();
    if (!body) continue;
    steps.push({ body, delay_days: Number(str(fd, `delay_${n}`, 4)) });
  }
  return steps;
}

export async function saveBatch(_: FormState, fd: FormData): Promise<FormState> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return { error: r.error };
  const id = str(fd, "batch_id", 40);
  if (!UUID.test(id)) return { error: "Batch not found." };
  const name = str(fd, "name", 120).trim();
  if (!name) return { error: "Give the batch a name." };
  const steps = stepsFrom(fd);
  const problem = stepsProblem(steps);
  if (problem) return { error: problem };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("outreach_batches")
    .update({ name, steps })
    .eq("id", id)
    .eq("workspace_id", r.ws.id)
    .select("id");
  if (error) return { error: error.message };
  if (!data?.length) return { error: "This batch can't be changed any more." };
  refresh();
  return { ok: "Saved." };
}

export async function requestBatchApproval(_: FormState, fd: FormData): Promise<FormState> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return { error: r.error };
  const id = str(fd, "batch_id", 40);
  if (!UUID.test(id)) return { error: "Batch not found." };
  const supabase = await createClient();
  const [{ data: batch }, { data: people }] = await Promise.all([
    supabase.from("outreach_batches").select("steps").eq("id", id).eq("workspace_id", r.ws.id).maybeSingle(),
    supabase.from("outreach_items").select("vars").eq("batch_id", id).eq("workspace_id", r.ws.id).limit(500),
  ]);
  if (!batch) return { error: "Batch not found." };
  const steps = (batch.steps ?? []) as OutreachStep[];
  const problem = stepsProblem(steps);
  if (problem) return { error: problem };
  const missing = Object.entries(missingCounts(steps, (people ?? []).map((p) => (p.vars ?? {}) as OutreachVars)));
  if (missing.length) {
    const [v, n] = missing[0]!;
    return { error: `${n} ${n === 1 ? "person has" : "people have"} no ${v.replace("_", " ")}. Add a fallback, like {{${v}|there}}, or remove them.` };
  }
  const { error } = await supabase.rpc("request_outreach_approval", { b: id });
  if (error) return { error: error.message };
  refresh();
  return { ok: "Sent to Approvals. Nothing is emailed until the workspace owner approves it.", link: `/app/${r.ws.slug}/approvals` };
}

export async function cancelBatch(fd: FormData): Promise<void> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return;
  const id = str(fd, "batch_id", 40);
  if (!UUID.test(id)) return;
  const supabase = await createClient();
  await supabase.rpc("cancel_outreach_batch", { b: id });
  refresh();
}

export async function deleteBatch(fd: FormData): Promise<void> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return;
  const id = str(fd, "batch_id", 40);
  if (!UUID.test(id)) return;
  const supabase = await createClient();
  await supabase.from("outreach_batches").delete().eq("id", id).eq("workspace_id", r.ws.id);
  redirect(`/app/${r.ws.slug}/leads/outreach`);
}

export async function removeFromBatch(fd: FormData): Promise<void> {
  const r = await member(str(fd, "slug", 100), "editor");
  if ("error" in r) return;
  const id = str(fd, "item_id", 40);
  if (!UUID.test(id)) return;
  const supabase = await createClient();
  await supabase.from("outreach_items").delete().eq("id", id).eq("workspace_id", r.ws.id);
  refresh();
}
