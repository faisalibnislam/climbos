"use server";

// Outreach › Deliverability: run the domain checks now, or a placement test from one mailbox.

import { refresh } from "next/cache";
import { userMessage } from "@/lib/db-errors";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DeliverabilityResult = { ok?: string; error?: string; requestId?: string };

export async function runDomainChecks(slug: string): Promise<DeliverabilityResult> {
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Viewers can't run checks. Ask an owner or editor." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("run_outreach_domain_check", { ws: ws.id });
  if (error) return { error: userMessage(error, "Couldn't start the checks") };
  refresh();
  return { ok: "Checking your domains. This takes about a minute.", requestId: String(data) };
}

export async function runPlacementTest(slug: string, mailbox: string): Promise<DeliverabilityResult> {
  if (!UUID.test(mailbox)) return { error: "Mailbox not found." };
  const ws = await workspaceBySlug(slug);
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Viewers can't run tests. Ask an owner or editor." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("start_outreach_placement_test", { mailbox });
  if (error) return { error: userMessage(error, "Couldn't start the test") };
  refresh();
  return { ok: "Test started. Results show here in about 30 minutes." };
}
