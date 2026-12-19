import { ZodError } from "zod";
import { perform } from "@/server/actions";
import { CloudError } from "@/server/cloud";
import { sameOrigin, token } from "@/server/session";
import { readable } from "@/server/tests";

/** Writing visitors can take minutes. */
export const maxDuration = 300;
const STATUS: Record<string, number> = { signed_out: 401, second_step: 401, forbidden: 403, suspended: 403, not_found: 404, slow_down: 429, offline: 503, server: 500 };
const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request) {
  // A program sends its token itself. A browser's cookie counts only for this site's own pages.
  const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1], mac = request.headers.get("x-climbos-client") === "mac";
  if (!mac && !sameOrigin(request)) return answer({ error: { code: "forbidden", message: "That request came from another site." } }, 403);
  try {
    const { fn, args } = (await request.json()) as { fn: string; args?: Record<string, unknown> };
    return answer({ value: (await perform({ token: mac ? (bearer ?? null) : await token(), request, mac }, String(fn), args ?? {})) ?? null });
  } catch (e) {
    if (e instanceof CloudError) return answer({ error: { code: e.code, message: e.message } }, STATUS[e.code] ?? 400);
    if (e instanceof ZodError) return answer({ error: { code: "invalid", message: readable(e) } }, 400);
    if (e instanceof SyntaxError || e instanceof TypeError) return answer({ error: { code: "invalid", message: "That request can’t be read." } }, 400);
    console.error("rpc", e instanceof Error ? e.message : e);
    return answer({ error: { code: "server", message: "climbOS had a problem. Try again in a minute." } }, 500);
  }
}
