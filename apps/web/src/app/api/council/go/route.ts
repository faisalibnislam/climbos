import { takeOver } from "@/server/council";
import { lost } from "@/server/lost";

/** Asking the members takes minutes, and goes on after the answer. */
export const maxDuration = 300;
/** A ticket is a few ids. */
const MOST = 4000;
const no = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });
/** Takes over a review of the Design council from the request that ran it so far. Only climbOS's own server can ask for it: each ticket carries its mark, is good for a minute and counts once. */
export async function POST(request: Request) {
  try {
    const body = await request.text();
    return no(body.length > MOST ? 403 : { no: 403, gone: 409, taken: 202 }[await takeOver(body, request.headers.get("x-climbos-mark") ?? "")]);
  } catch (e) { lost("council go", e); return no(500); }
}
