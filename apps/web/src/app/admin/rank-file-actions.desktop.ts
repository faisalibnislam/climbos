// Desktop twin of rank-file-actions.ts (docs/stage4-conversion.md, "Actions"): the rank file lives in the Mac's
// data folder, so the engine downloads, reports and removes it (apps/mac/src/engine/engine-api.ts,
// /__climbos/admin/rank-file), checking the person is an Owner or Admin and saving the switch as them.
import { refresh } from "next/cache";
import { EngineError, engineApi } from "@/desktop/data/engine";
import type { FormState } from "@/app/actions";
import type { RankFileState } from "./rank-file-actions";

export async function rankFileState(): Promise<RankFileState> {
  try {
    return await engineApi<RankFileState>("/__climbos/admin/rank-file");
  } catch {
    return { available: false, status: { state: "missing" } };
  }
}

async function change(path: "/__climbos/admin/rank-file/download" | "/__climbos/admin/rank-file/remove"): Promise<FormState> {
  try {
    const r = await engineApi<{ ok?: string }>(path, {});
    refresh();
    return { ok: r.ok ?? "Done" };
  } catch (e) {
    return { error: e instanceof EngineError ? e.message : "Couldn't do that." };
  }
}

export const downloadRankFile = () => change("/__climbos/admin/rank-file/download");
export const removeRankFile = () => change("/__climbos/admin/rank-file/remove");
