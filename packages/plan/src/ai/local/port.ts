// How the router reaches this computer's local models. The Mac engine
// registers one (apps/mac/src/engine/models/ai-local.ts) when its models
// service starts; the hosted web app and worker register none, so they run in
// the cloud as before. Tests pass their own through AiRunPorts.local.

import type { LocalAiFeature } from "./features";
import type { LocalLanguageModel } from "./model";
import type { FallbackReason, Route } from "./route";

/** One line of the AI route log (Admin › Local AI models): a local run, a fallback, or one cloud attempt. */
export type AiRouteEvent = {
  kind: "local" | "fallback" | "cloud_attempt";
  feature: string;
  workspaceId?: string | null;
  /** Why the run went to the cloud (fallbacks), or why a local or cloud attempt failed. */
  reason?: FallbackReason | string | null;
  detail?: string | null;
  provider?: string | null;
  model?: string | null;
  tier?: string | null;
  outcome?: "succeeded" | "failed" | "skipped" | null;
  ms?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costUsd?: number | null;
  runId?: string | null;
};

export interface LocalAiPort {
  /** Where this feature should run now (model choice, or the cloud and why). */
  route(feature: LocalAiFeature): Promise<Route>;
  /** The local model, ready to call. */
  model(name: string, feature: LocalAiFeature): LocalLanguageModel;
  /** This Mac's memory tier, for the log. */
  tier(): Promise<string | null>;
  /** Writes one route-log line. Never throws. */
  record(event: AiRouteEvent): Promise<void>;
}

let registered: LocalAiPort | null = null;

export function setLocalAi(port: LocalAiPort | null): void {
  registered = port;
}

export const localAi = () => registered;
