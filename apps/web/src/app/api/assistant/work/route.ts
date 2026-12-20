// The backend calls this when a standing instruction is due. Nobody else has the secret.
import { timingSafeEqual } from "node:crypto";
import { work } from "@/server/assistant";
import { env } from "@/server/cloud";

export const maxDuration = 300;
const right = (given: string) => { const a = Buffer.from(given), b = Buffer.from(`Bearer ${env("WEB_SECRET")}`); return a.length === b.length && timingSafeEqual(a, b); };

export async function POST(request: Request) {
  if (!right(request.headers.get("authorization") ?? "")) return new Response(null, { status: 401 });
  const { go, token } = (await request.json()) as { go: string; token: string };
  await work(String(token), String(go), AbortSignal.timeout(285_000));
  return new Response(null, { status: 204 });
}
