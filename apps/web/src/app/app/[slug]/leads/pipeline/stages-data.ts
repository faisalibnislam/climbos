// The workspace's pipeline stages for server pages (G13). Falls back to the defaults when the table isn't there yet.
import type { createClient } from "@/lib/supabase/server";
import { DEFAULT_STAGES, type PipelineStage } from "./stages";

export async function loadStages(supabase: Awaited<ReturnType<typeof createClient>>, workspaceId: string): Promise<PipelineStage[]> {
  const { data, error } = await supabase.from("pipeline_stages").select("key, name, probability").eq("workspace_id", workspaceId).order("position").order("created_at");
  if (error || !data?.length) return DEFAULT_STAGES;
  return data as PipelineStage[];
}
