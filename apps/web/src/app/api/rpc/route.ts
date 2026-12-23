import { ZodError } from "zod";
import { perform } from "@/server/actions";
import { CloudError } from "@/server/cloud";
import { sameOrigin, token } from "@/server/session";
import { readable } from "@/server/tests";
import { lost } from "@/server/lost";

/** Writing visitors can take minutes. */
export const maxDuration = 300;
const STATUS: Record<string, number> = { signed_out: 401, second_step: 401, forbidden: 403, suspended: 403, not_found: 404, slow_down: 429, offline: 503, server: 500 };
const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request) {
  // The cookie counts only for this site's own pages.
  if (!sameOrigin(request)) return answer({ error: { code: "forbidden", message: "That request came from another site." } }, 403);
  try {
    const { fn, args } = (await request.json()) as { fn: string; args?: Record<string, unknown> };
    return answer({ value: (await perform({ token: await token(), request }, String(fn), args ?? {})) ?? null });
  } catch (e) {
    if (e instanceof CloudError) return answer({ error: { code: e.code, message: e.message } }, STATUS[e.code] ?? 400);
    if (e instanceof ZodError) return answer({ error: { code: "invalid", message: readable(e) } }, 400);
    // Reading a broken body can throw a TypeError, and so can a bug of ours.
    if (e instanceof TypeError) lost("rpc", e);
    if (e instanceof SyntaxError || e instanceof TypeError) return answer({ error: { code: "invalid", message: "That request can’t be read." } }, 400);
    lost("rpc", e);
    return answer({ error: { code: "server", message: "climbOS had a problem. Try again in a minute." } }, 500);
  }
}
