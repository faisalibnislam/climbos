// Pictures of an imported ad or post, fetched and kept as the team's uploads.
import "server-only";
import { pictureOf } from "@climbos/cloud/accounts";
import type { Args } from "@climbos/cloud/client";
import { cloud, CloudError } from "./cloud";
import { fetchImages } from "./email-images";
import { keep } from "./tests";

/** Pictures in one import. */
const MOST = 4;

/**
 * Fetches up to 4 imported pictures the way an email's pictures are fetched, and keeps them as the team's uploads.
 * The addresses come from the browser, so each is checked again here: only Meta's own picture hosts are asked. One that can't be fetched is left out.
 */
export async function pictures(a: { token: string | null; request: Request }, p: { team: NonNullable<Args<"web", "teams.get">["team"]>; urls: string[] }): Promise<{ id: string; name: string; mime: string; size: number }[]> {
  const token = a.token;
  if (!token) throw new CloudError("signed_out", "Sign in to continue.");
  if (!Array.isArray(p.urls) || !p.urls.every((u) => typeof u === "string")) throw new CloudError("invalid", "Those aren’t pictures climbOS can fetch.");
  if (p.urls.length > MOST) throw new CloudError("invalid", `An import brings ${MOST} pictures at most.`);
  if ((await cloud("teams.get", { token, team: p.team })).role === "viewer") throw new CloudError("forbidden", "Viewers can’t start tests. Ask a member to do it.");
  const found = await fetchImages(p.urls.map(pictureOf).filter((u) => u !== null)), out: { id: string; name: string; mime: string; size: number }[] = [];
  for (const [n, { bytes, mime }] of found.entries()) {
    const name = `picture-${n + 1}.${mime === "image/jpeg" ? "jpg" : mime.slice(6)}`;
    out.push({ id: await keep({ token, team: p.team }, { bytes, mime, name }), name, mime, size: bytes.byteLength });
  }
  return out;
}
