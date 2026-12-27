// What YouTube says of a public video: its title, who made it and its picture. Asked at the one address YouTube has for this, and nothing of the video itself is ever fetched.
import "server-only";
import { watchPage, youtubeOf } from "@climbos/engine/media";
import { cut } from "@climbos/cloud/cut";
import { MOST_TITLE } from "@/lib/writing-words";
import { NO_LINK, NO_LINKS } from "@/lib/media-words";
import { oneLine } from "@/lib/subject-lines";
import { cloud, CloudError } from "./cloud";
import { fetchPublic, type Refused } from "./link";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
/** Whether anything can be listened to, whether links are taken, and which model listens. The platform owner decides it in Admin. While nobody can say, both are on, and the start itself still asks. */
export async function listener(): Promise<{ ready: boolean; links: boolean; model?: string }> { try { return await cloud("models.listening", {}); } catch { return { ready: true, links: true }; } }

const PRIVATE = "This video is private or may not be shown elsewhere, so add the video file.", GONE = "There is no public video at this address.", AWAY = "YouTube couldn’t be reached. Try again in a minute.";
/** The only host a video's picture may come from, by its whole name. */
const PICTURES = "i.ytimg.com";
export type Tube = { id: string; title: string; by: string; /** Where its picture is, or null when that is anywhere but at YouTube's own host. */ picture: string | null };

/** The public video a link leads to. Refuses one that isn't there or isn't public, with the reason. */
export async function videoAt(link: string): Promise<Tube> {
  const id = youtubeOf(link) ?? bad(NO_LINK);
  if (!(await listener()).links) return bad(NO_LINKS);
  const got = await fetchPublic(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchPage(id))}`, { allowed: (m) => m === "application/json" || m === "text/json", most: 100_000, seconds: 8, accept: "application/json" })
    .catch((e: Refused) => bad(e.status === 401 || e.status === 403 ? PRIVATE : e.status === 404 || e.status === 400 ? GONE : AWAY));
  let said: Record<string, unknown>;
  try { said = JSON.parse(new TextDecoder().decode(got.bytes)) as Record<string, unknown>; } catch { return bad(AWAY); }
  const text = (v: unknown) => (typeof v === "string" ? cut(oneLine(v), MOST_TITLE) : ""), picture = pictureAt(said?.thumbnail_url);
  return { id, title: text(said?.title), by: text(said?.author_name), picture };
}
function pictureAt(v: unknown): string | null {
  try { const u = new URL(String(v)); return typeof v === "string" && u.protocol === "https:" && u.host === PICTURES && !u.username ? u.href : null; } catch { return null; }
}
/** Its picture as a data: address, since a page can't draw one from another website. Null when it can't be had: the test goes without. */
export async function pictureOf(t: Tube): Promise<string | null> {
  if (!t.picture) return null;
  const stay = async (to: string) => { if (!pictureAt(to)) bad(AWAY); };
  const got = await fetchPublic(t.picture, { allowed: (m) => /^image\/(jpeg|webp|png)$/.test(m), most: 1024 * 1024, seconds: 8, accept: "image/jpeg", before: stay }).catch(() => null);
  return got && `data:${got.mime};base64,${Buffer.from(got.bytes).toString("base64")}`;
}
