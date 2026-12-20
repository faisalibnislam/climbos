// Where the visits script sends to. Looks at who sends, passes on what may be kept, and answers only to the website it belongs to. The sender's address is used to slow down floods, in memory, and kept nowhere.
import { z } from "zod";
import { cloud, CloudError } from "@/server/cloud";
import { ipOf } from "@/server/session";

const MOST = 4096, short = z.string().max(200), id = z.string().regex(/^[\w-]{10,64}$/);
const input = z.object({
  key: z.string().regex(/^[\w-]{10,40}$/), visitor: z.string().regex(/^[\w-]{20,64}$/).optional(), ticket: z.string().regex(/^[\w-]{30,64}$/).optional().catch(undefined),
  hits: z.array(z.object({ id, kind: z.enum(["view", "time", "click", "form", "bye"]), page: z.string().max(2000), name: z.string().transform((s) => s.slice(0, 80)).optional(), seconds: z.number().min(0).max(1e6).optional(), from: short.optional(), utm: z.object({ source: short.optional(), medium: short.optional(), campaign: short.optional() }).optional() })).min(1).max(5),
});
/** Robots that say what they are, and browsers driven by a program. */
const ROBOT = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|scan|monitor|uptime|curl|wget|python|java\/|okhttp|axios|node-fetch|go-http|phantom|puppeteer|playwright|selenium|facebookexternalhit|climbos/i;
const deviceOf = (ua: string) => (/ipad|tablet|android(?!.*mobile)/i.test(ua) ? "tablet" : /mobi|iphone|ipod/i.test(ua) ? "phone" : "computer") as "tablet" | "phone" | "computer";

const seen = new Map<string, number>();
let minute = 0;
/** 120 a minute from one address, on this server. The backend has a limit for each website too. */
function flood(ip: string) {
  const now = Math.floor(Date.now() / 60_000);
  if (now !== minute || seen.size > 20_000) { seen.clear(); minute = now; }
  const n = (seen.get(ip) ?? 0) + 1;
  seen.set(ip, n);
  return n > 120;
}
/** The text, or null when there's more than it may be. Doesn't trust the length the sender gives. */
async function read(request: Request) {
  const from = request.body?.getReader(), parts: Uint8Array[] = [];
  for (let size = 0; from; ) { const { done, value } = await from.read(); if (done) break; size += value.length; if (size > MOST) { await from.cancel(); return null; } parts.push(value); }
  return Buffer.concat(parts).toString("utf8");
}
const no = (status: number) => new Response(null, { status });

export async function POST(request: Request) {
  const h = request.headers, origin = h.get("origin") ?? "", ua = h.get("user-agent") ?? "";
  let host: string;
  try { const u = new URL(origin); if ((u.protocol !== "https:" || u.port) && (process.env.NODE_ENV === "production" || u.hostname !== "localtest.me")) return no(403); host = u.hostname; } catch { return no(403); }
  // Nothing is counted for these, and the script isn't told, so it has nothing to work around.
  if (!ua || ROBOT.test(ua) || h.get("sec-gpc") === "1" || h.get("dnt") === "1") return no(204);
  if (flood(ipOf(h))) return no(429);
  const body = await read(request).catch(() => null);
  if (body === null) return no(413);
  let data: z.infer<typeof input>;
  try { data = input.parse(JSON.parse(body)); } catch { return no(400); }
  const country = h.get("x-vercel-ip-country") ?? "";
  try {
    await cloud("traffic.heard", { ...data, host, device: deviceOf(ua), ...(/^[A-Z]{2}$/.test(country) ? { country } : {}) });
    return new Response(null, { status: 204, headers: { "access-control-allow-origin": origin, vary: "origin" } });
  } catch (e) { return no(e instanceof CloudError ? ({ not_found: 403, slow_down: 429, invalid: 400 }[e.code as string] ?? 503) : 500); }
}
