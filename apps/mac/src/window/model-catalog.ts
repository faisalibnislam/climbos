import type { PGlite } from "@electric-sql/pglite";
import { ModelManager } from "../engine/models/manager";
import type { LocalModelsService, ModelCatalog } from "../engine/models/service";
import { windowShellClient } from "./shell-services";

// The model catalogue in the background window (main's model manager): each model's active pinned version and the
// gate in force on this Mac, read from what the engine's ModelManager saves (climbos_local.settings
// "model_manager"), so the window's router loads the same files the engine would. The manager itself (update
// checks, staging, gates, switches, rollbacks) runs in the Rust app on native PostgreSQL (src-tauri/src/models/manager),
// else in the engine. Read-only here: notes of use and errors go to the Rust manager (`models.note`, which ignores
// them when it isn't running), never written to the state from here.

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
  noteUsed(name: string): void {
    void windowShellClient().request("models.note", { name }, 5_000).catch(() => undefined);
  }
  noteError(name: string, error: string): void {
    void windowShellClient().request("models.note", { name, error }, 5_000).catch(() => undefined);
  }
  busy(): string | null {
    return null;
  }
}
