"use server";

// Buying-signal settings (Leads › Scoring): weights per kind, which kinds to
// watch, keywords for the offer, and AI's "Likely need". Saved through
// save_intent_settings(), which rescores the workspace at once.

import { refresh } from "next/cache";
import { DEFAULT_STRENGTH, SIGNAL_KINDS, WATCHABLE_KINDS, cleanWeights, type IntentWeights } from "@climbos/leads/intent";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { FormState } from "./actions";

export async function saveIntentSettings(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws) return { error: "Workspace not found." };
  if (ws.role === "viewer") return { error: "Only people on the team can change buying signal settings." };
  const supabase = await createClient();
  const { data: current } = await supabase.from("intent_settings").select("learned").eq("workspace_id", ws.id).maybeSingle();
  const learned = cleanWeights((current?.learned as { weights?: unknown } | null)?.weights);
  // A slider left where it was (on the default, or on the learned weight) isn't an override.
  const weights: IntentWeights = {};
  for (const k of SIGNAL_KINDS) {
    const raw = fd.get(`weight_${k}`);
    if (raw === null || String(raw).trim() === "") continue;
    const v = Math.round(Number(raw)) / 100;
    if (!Number.isFinite(v)) return { error: "Weights must be numbers." };
    const base = learned[k] ?? DEFAULT_STRENGTH[k];
    if (Math.abs(v - base) >= 0.01) weights[k] = Math.min(1, Math.max(0, v));
  }
  const watch: Record<string, boolean> = {};
  for (const k of WATCHABLE_KINDS) watch[k] = fd.get(`watch_${k}`) === "on";
  const keywords = String(fd.get("keywords") ?? "")
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 30);
  const { error } = await supabase.rpc("save_intent_settings", {
    ws: ws.id,
    weights_in: weights,
    watch_in: watch,
    keywords_in: keywords,
    ai_match_in: fd.get("ai_match") === "on",
  });
  if (error) return { error: /^Only /.test(error.message) ? error.message : "We couldn't save the signal settings." };
  refresh();
  return { ok: "Saved. Intent scores were updated." };
}
