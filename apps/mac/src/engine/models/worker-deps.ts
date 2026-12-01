import type { LocalModelsService } from "./service";

/**
 * What the local models give the worker's tasks (stage 2b, topic clustering), the same in the engine (main.ts,
 * window-main.ts) and the background window (stage 5), so they can't drift apart: nothing without the shell (no Rust
 * models). No Node APIs.
 */
export function workerModelDeps(models: LocalModelsService | null, shellAvailable: boolean) {
  if (!models || !shellAvailable) return {};
  return {
    refineFacts: models.refineFacts,
    classifyHeadlines: models.classifyHeadlines,
    intel: { embed: models.embedForTopics, localProblems: models.suggestProblems },
    topics: { embed: models.embedForCompanies, knn: models.knn, label: models.labelGroup },
    // Business profile suggestions (main's profile relevance): the Mac's GLiNER, e5 and Qwen through the router.
    businessProfile: { models: models.businessProfileModels() },
  };
}
