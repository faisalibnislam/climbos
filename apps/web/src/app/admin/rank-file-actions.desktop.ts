// Desktop twin of rank-file-actions.ts (docs/stage4-conversion.md, "Actions"): the rank file lives in each Mac's
// data folder and arrives on its own (apps/mac/src-tauri/src/ranks_auto.rs); the app reports this Mac's status and
// every team Mac's (/__climbos/admin/rank-file), for Owners and Admins. The switch is the platform setting
// source_common_crawl_ranks, saved by the Data sources row like every other source's.
import { engineApi } from "@/desktop/data/engine";
import type { RankFileState } from "@/lib/rank-file";

export type { RankFileState } from "@/lib/rank-file";

export async function rankFileState(): Promise<RankFileState> {
  try {
    return await engineApi<RankFileState>("/__climbos/admin/rank-file");
  } catch {
    return { available: false, status: { state: "missing" } };
  }
}
