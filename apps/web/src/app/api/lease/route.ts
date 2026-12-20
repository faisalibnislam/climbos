import { cloud, CloudError } from "@/server/cloud";

/** What the holder of a test's lease may do: the Mac app's helper, while it plays that test. The backend checks the lease. */
const allowed = ["runs.save", "runs.uploadUrl", "runs.addImage", "runs.beat", "runs.letGo", "runs.picture"] as const;
type Fn = (typeof allowed)[number];

export async function POST(request: Request) {
  const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  const { fn, args } = ((await request.json().catch(() => null)) ?? {}) as { fn?: Fn; args?: { lease?: unknown; by?: { lease?: unknown } } }, lease = args?.lease ?? args?.by?.lease;
  if (!fn || !allowed.includes(fn) || typeof lease !== "string" || lease.length < 16) return answer({ error: { code: "invalid", message: "That request can’t be read." } }, 400);
  try { return answer({ value: (await cloud(fn, args as never)) ?? null }); } catch (e) {
    if (e instanceof CloudError) return answer({ error: { code: e.code, message: e.message } }, e.code === "offline" ? 503 : e.code === "lost_lease" ? 409 : 400);
    console.error("lease", e instanceof Error ? e.message : e);
    return answer({ error: { code: "server", message: "climbOS had a problem. Try again in a minute." } }, 500);
  }
}
