// For the team's own server: this visitor is that person. It needs an API key that may change the CRM, so a page can't claim it. POST {"visitor": climbos.id(), "email": "…"} or {"visitor", "person"}.
import { z } from "zod";
import { cloud, CloudError } from "@/server/cloud";

const input = z.object({ visitor: z.string().max(64), email: z.string().max(320).optional(), person: z.string().max(64).optional() });
const said = (status: number, message: string) => Response.json({ error: { message } }, { status, headers: { "cache-control": "no-store" } });
export async function POST(request: Request) {
  const token = /^Bearer (\S{10,300})$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return said(401, "Send your API key as a Bearer token.");
  if (Number(request.headers.get("content-length") ?? 0) > 4096) return said(413, "That’s too large.");
  const body = input.safeParse(await request.json().catch(() => null));
  if (!body.success) return said(400, "Send visitor, and an email or a person.");
  try { return Response.json(await cloud("traffic.identify", { token, team: null, ...body.data })); } catch (e) {
    if (!(e instanceof CloudError)) return said(500, "climbOS had a problem.");
    return said({ signed_out: 401, forbidden: 403, not_found: 404, slow_down: 429, invalid: 400 }[e.code as string] ?? 503, e.message);
  }
}
