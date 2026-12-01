import type { PGlite } from "@electric-sql/pglite";
import { ModelManager } from "../engine/models/manager";
import type { LocalModelsService, ModelCatalog } from "../engine/models/service";

// The model catalogue in the background window (main's model manager): each model's active pinned version and the
// gate in force on this Mac, read from what the engine's ModelManager saves (climbos_local.settings
// "model_manager"), so the window's router loads the same files the engine would. The manager itself (update
// checks, staging, gates, switches, rollbacks) stays in the engine with the model files. Read-only here: notes of use
// and errors aren't written back (they would overwrite the engine's newer state); the engine's own calls keep them.

export class WindowModelCatalog implements ModelCatalog {
  private readonly manager: ModelManager;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(db: PGlite, models: LocalModelsService) {
    this.manager = new ModelManager({
      models,
      shell: null as never,
      query: (sql, params) => db.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }>,
      hf: null as never,
      deviceId: () => null,
    });
  }

  /** Reads the saved catalogue now, then every few minutes (a switch or rollback in the engine shows up here). */
  async start(everyMs = 5 * 60_000): Promise<void> {
    await this.manager.load();
    this.timer ??= setInterval(() => void this.manager.load(), everyMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  entries() {
    return this.manager.entries();
  }
  gate<G extends Parameters<ModelCatalog["gate"]>[0]>(base: G): G {
    return this.manager.gate(base);
  }
  noteUsed(): void {}
  noteError(): void {}
  busy(): string | null {
    return null;
  }
}
