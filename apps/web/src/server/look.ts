// Asks the runner to read a page or a few pages of a website, for Marketing critics, the Design council and the desk tools.
import "server-only";
import { CloudError, env } from "./cloud";

/** A little longer than the runner takes at most, so that it is the one who says what went wrong. */
const READ = 115_000;
export async function readBy<T>(ask: { url?: string; pages?: number; /** Other pages to read beside it, or alone. */ also?: { url: string; rival?: true }[]; /** Whose read it is. The runner reads one website at a time for each team, so that none takes the places of the others, and their own key for their own website goes along. Whoever asks is in it. A runner from before passes over it. */ team: string; /** Only whether the page lets climbOS in. */ enters?: true; /** For the Design council (council-reader.ts): with the menu and what stands on each picture; a prototype's link on one device; or a way through a flow with this task, and who pays for it. */ council?: true; prototype?: true; device?: "desktop" | "phone"; task?: string; by?: object }, sorry: string, until?: AbortSignal, /** Which of its ways to look. */ at: "look" | "site" | "walk" = "look", most = READ): Promise<T> {
  const r = await fetch(`${env("RUNNER_URL")}/${at}`, { method: "POST", headers: { authorization: `Bearer ${env("RENDER_SECRET")}`, "content-type": "application/json" }, body: JSON.stringify(ask), signal: until ? AbortSignal.any([until, AbortSignal.timeout(most)]) : AbortSignal.timeout(most) }).catch(() => null);
  until?.throwIfAborted();
  const got = (await r?.json().catch(() => null)) as (T & { error?: { code: string; message: string } }) | null;
  // The runner has to begin its answer before it knows how it ends, so an error can come with any status.
  // A walk that was cut short brings the steps it made, with the reason beside them. Those are paid for, so they aren't thrown away.
  if (at === "walk" && got && Array.isArray((got as { steps?: unknown }).steps) && (got as { steps?: unknown[] }).steps!.length) return got;
  if (!r?.ok || !got || got.error) throw got?.error ? new CloudError(got.error.code, got.error.message) : new CloudError("server", sorry);
  return got;
}
