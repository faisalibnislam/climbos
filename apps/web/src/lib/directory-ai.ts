// The Directory's local AI in the window (Mac app): suggested searches from the
// business profile (climbos_directory_suggest, the small local Qwen; the rules
// in packages/leads when it can't) and the fit order's meaning
// (climbos_directory_fit_meaning, e5). Local only: neither ever goes to the
// cloud. Without the Mac (tests, the web app) both are off and the rules answer.

"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { DirectoryProfileAi } from "@climbos/leads/business-profile";
import { hasEngine } from "./smart-search";

export type SuggestAnswer = { searches: unknown; source: "model" | "none"; model: string | null; ms: number };
export type MeaningSet = { anchors: string[]; texts: string[] };
export type MeaningAnswer = { sets: { best: ({ i: number; score: number } | null)[] }[] | null; ms: number };

export type DirectoryAiClient = {
  /** True in the Mac app, where the engine answers. */
  available: boolean;
  suggest(ws: string, ai: Pick<DirectoryProfileAi, "version" | "facts" | "context">, signal?: AbortSignal): Promise<SuggestAnswer | null>;
  meaning(ws: string, sets: MeaningSet[], signal?: AbortSignal): Promise<MeaningAnswer | null>;
};

export function createDirectoryAiClient(supabase: SupabaseClient, available = hasEngine()): DirectoryAiClient {
  return {
    available,
    async suggest(ws, ai, signal) {
      if (!available) return null;
      // The engine needs only the ids, kinds and labels; the filters are built here.
      let call = supabase.rpc("climbos_directory_suggest", { ws, version: ai.version, facts: ai.facts.map(({ id, kind, label }) => ({ id, kind, label })), context: ai.context });
      if (signal) call = call.abortSignal(signal);
      const { data, error } = await call;
      return error ? null : (data as SuggestAnswer);
    },
    async meaning(ws, sets, signal) {
      if (!available) return null;
      let call = supabase.rpc("climbos_directory_fit_meaning", { ws, sets });
      if (signal) call = call.abortSignal(signal);
      const { data, error } = await call;
      return error ? null : (data as MeaningAnswer);
    },
  };
}

/** No engine: the rules alone, no meaning. */
export const noDirectoryAi: DirectoryAiClient = { available: false, suggest: async () => null, meaning: async () => null };
