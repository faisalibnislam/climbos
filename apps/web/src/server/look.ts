// Asks the runner to read a page or a few pages of a website, for Marketing critics and the desk tools.
import "server-only";
import { CloudError, env } from "./cloud";

/** A little longer than the runner takes at most, so that it is the one who says what went wrong. */
const READ = 115_000;
/** `team` is whose read it is: the runner reads one website at a time for each, so that no team takes the places of the others. A runner from before it knew that passes over it. */
export async function readBy<T>(team: string, ask: { url?: string; pages?: number; /** Other pages to read beside it, or alone. */ also?: { url: string; rival?: true }[] }, sorry: string, until?: AbortSignal, /** Which of its ways to look. */ at: "look" | "site" = "look"): Promise<T> {
  const r = await fetch(`${env("RUNNER_URL")}/${at}`, { method: "POST", headers: { authorization: `Bearer ${env("RENDER_SECRET")}`, "content-type": "application/json" }, body: JSON.stringify({ ...ask, team }), signal: until ? AbortSignal.any([until, AbortSignal.timeout(READ)]) : AbortSignal.timeout(READ) }).catch(() => null);
  until?.throwIfAborted();
  const got = (await r?.json().catch(() => null)) as (T & { error?: { code: string; message: string } }) | null;
  // The runner has to begin its answer before it knows how it ends, so an error can come with any status.
  if (!r?.ok || !got || got.error) throw got?.error ? new CloudError(got.error.code, got.error.message) : new CloudError("server", sorry);
  return got;
}
