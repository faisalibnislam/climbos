// What the enrichment steps need from the local models (stage 2b). The Mac app
// answers through its Rust shell (apps/mac/src/engine/models/client.ts); the
// quality gate through the climbos-models CLI; tests with fakes.

export type Entity = { text: string; label: string; score: number; start: number; end: number };

export type LocalModels = {
  /** Unit vectors (e5: prefix texts with "query: " or "passage: "). Null when the embedding model isn't installed. */
  embed(texts: string[]): Promise<number[][]>;
  /** GLiNER spans over the threshold; empty when the entity model isn't installed. */
  extractEntities(text: string, labels: string[], threshold?: number): Promise<Entity[]>;
  /** JSON matching the schema from the tier's Qwen; null when this Mac's tier has no language model. */
  generateJson<T = unknown>(prompt: string, schema: Record<string, unknown>, opts?: { system?: string; maxTokens?: number }): Promise<T | null>;
  /** Which models are installed and usable now. */
  has: { embed: boolean; entities: boolean; llm: boolean };
};

/** Where a model-found fact came from, kept with the fact. */
export type ModelSource = "gliner" | "qwen" | "e5";
