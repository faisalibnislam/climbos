// Pictures of an imported ad or post, fetched and kept as the team's uploads.
import "server-only";
import type { Args } from "@climbos/cloud/client";
import { CloudError } from "./cloud";

/** Fetches up to 4 imported pictures the way an email's pictures are fetched, and keeps them as the team's uploads. */
export async function pictures(_a: { token: string | null; request: Request }, _p: { team: Args<"web", "teams.get">["team"]; urls: string[] }): Promise<{ id: string; name: string; mime: string; size: number }[]> {
  throw new CloudError("not_built", "This isn’t built yet.");
}
