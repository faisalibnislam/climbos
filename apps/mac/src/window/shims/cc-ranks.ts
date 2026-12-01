// packages/seo/src/cc-ranks.ts for the background window (vite.config.ts maps it here): the
// names and pure helpers, and a rank store that is off. The rank file is a large index read with
// node:fs streams; enrichment, which reads it, still runs in the engine (stage 5 "Left").
import type { RankLevel, RankLookup, RankStatus } from "../../../../../packages/seo/src/cc-ranks-core";

export * from "../../../../../packages/seo/src/cc-ranks-core";

export type RankStoreOptions = { dir: string | null; level?: RankLevel };

export class RankStore {
  readonly level: RankLevel;
  constructor(opts: RankStoreOptions = { dir: null }) {
    this.level = opts.level ?? "domain";
  }
  get enabled(): boolean {
    return false;
  }
  async status(): Promise<RankStatus> {
    return { state: "missing" } as RankStatus;
  }
  async lookup(_site: string): Promise<RankLookup> {
    return { state: "off", reason: "The rank file isn't read in the background window." };
  }
}

export const rankDirFromEnv = (): string | null => null;
let shared: RankStore | null = null;
export const sharedRankStore = (): RankStore => (shared ??= new RankStore());

const offHere = () => new Error("The rank file is built and read in the engine, not the background window.");
export async function buildRankIndex(): Promise<never> {
  throw offHere();
}
export class RankIndex {
  static async open(): Promise<never> {
    throw offHere();
  }
}
