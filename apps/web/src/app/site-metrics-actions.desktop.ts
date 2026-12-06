// Desktop twin of site-metrics-actions.ts (docs/stage4-conversion.md, "Actions"). Adding and removing a competitor
// only use the signed-in person's client, so they run as they are. Reading the sites goes to the engine, which looks
// up link ranks in the rank file on this Mac (api/endpoints/site_metrics.rs).
import { refresh } from "next/cache";
import { engineApi } from "@/desktop/data/engine";
import type { RefreshResult } from "./site-metrics-actions";

export const DESKTOP_AS_IS = ["addCompetitor", "removeCompetitor"];

export async function refreshSiteMetrics(slug: string, opts: { force?: boolean } = {}): Promise<RefreshResult> {
  try {
    const r = await engineApi<RefreshResult>("/__climbos/site-metrics/refresh", { slug, force: !!opts.force });
    if (r.read) refresh();
    return r;
  } catch {
    return { error: "Couldn't read the sites just now; climbOS tries again next time.", read: 0 };
  }
}
