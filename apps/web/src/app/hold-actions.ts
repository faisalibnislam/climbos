"use server";

import { refresh } from "next/cache";
import { userMessage } from "@/lib/db-errors";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// An ad launch that stopped part-way stays on hold until the owner has checked the
// ad account. clear_ad_launch_hold (migration 20261129300000) checks the caller owns
// the campaign's workspace, and queues the launch again when it is approved.
// forget_platform drops the link to the half-made platform campaign so the next
// launch builds a new one; the database refuses it once the campaign has run.
export async function clearLaunchHold(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role !== "owner") return { error: "Only the workspace owner can do this." };
  const id = String(fd.get("id") ?? "");
  if (!UUID.test(id)) return { error: "Campaign not found." };
  const forget = fd.get("forget") === "yes";
  const supabase = await createClient();
  const { error } = await supabase.rpc("clear_ad_launch_hold", { campaign: id, forget_platform: forget });
  if (error) return { error: userMessage(error, "We couldn't restart the launch. Try again in a minute.") };
  refresh();
  return { ok: forget ? "Done. The next launch starts a new campaign." : "Done. climbOS will try the launch again." };
}

// An email climbOS sent but couldn't confirm. The person checks their Sent folder and
// says what happened; resolve_outreach_send checks they can edit the workspace.
export async function resolveOutreachSend(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws || ws.role === "viewer") return { error: "Only owners and editors can do this." };
  const id = String(fd.get("item_id") ?? "");
  if (!UUID.test(id)) return { error: "We couldn't find that email." };
  const answer = String(fd.get("was_sent") ?? "");
  if (answer !== "yes" && answer !== "no") return { error: "Say whether the email was sent." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("resolve_outreach_send", { item: id, was_sent: answer === "yes" });
  if (error) return { error: userMessage(error, "We couldn't save that. Try again in a minute.") };
  refresh();
  return { ok: "Thanks, saved." };
}
