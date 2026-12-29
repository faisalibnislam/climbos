// Calls the backend from the web server or a runner. Never from a browser: it carries the service secret.
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { Runner, Web } from "./table";

type Table = { web: Web; runner: Runner };
type Ref<S extends keyof Table, F extends keyof Table[S]> = Table[S][F] extends readonly [string, infer R extends import("convex/server").FunctionReference<any, any>] ? R : never;
export type Args<S extends keyof Table, F extends keyof Table[S]> = FunctionArgs<Ref<S, F>>;
export type Result<S extends keyof Table, F extends keyof Table[S]> = FunctionReturnType<Ref<S, F>>;

/** What the holder of a test's lease may do through the website: the Mac app's helper, while it plays that test. The backend checks the lease. */
export const LEASED = ["runs.save", "runs.uploadUrl", "runs.addImage", "runs.keepWords", "runs.beat", "runs.near", "runs.letGo", "runs.picture", "runs.asset", "runs.copy", "problems.known", "listen.wanted", "passes.leased"] as const satisfies readonly (keyof Web & keyof Runner)[];

export class CloudError extends Error {
  /** `answered` is set when the backend itself said it, and not something on the way. A change it calls broken was undone whole. */
  constructor(public code: string, message: string, public answered = false) { super(message); this.name = "CloudError"; }
}

export function cloud<S extends keyof Table>(service: S, base: string, secret: string) {
  return async <F extends keyof Table[S] & string>(fn: F, args: Args<S, F>): Promise<Result<S, F>> => {
    let response: Response;
    try {
      response = await fetch(`${base}/rpc/${service}`, {
        method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify({ fn, args }), cache: "no-store", signal: AbortSignal.timeout(30_000),
      });
    } catch { throw new CloudError("offline", "climbOS couldn’t be reached. Try again in a minute."); }
    const body = (await response.json().catch(() => null)) as { value?: unknown; error?: { code: string; message: string } } | null;
    if (!response.ok || !body || body.error) throw new CloudError(body?.error?.code ?? "server", body?.error?.message ?? "climbOS had a problem. Try again in a minute.", Boolean(body?.error));
    return body.value as Result<S, F>;
  };
}
