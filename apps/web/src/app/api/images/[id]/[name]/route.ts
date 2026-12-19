import { cloud } from "@/server/cloud";
import { token } from "@/server/session";

/** A screenshot from one of the team's tests. A step's picture never changes, so the browser may keep it. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; name: string }> }) {
  const { id, name } = await params, t = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? (await token()), team = new URL(request.url).searchParams.get("team");
  if (!t || !team) return new Response(null, { status: 401 });
  const url = await cloud("runs.image", { token: t, team: team as never, uuid: id, name }).catch(() => null);
  const file = url ? await fetch(url, { cache: "no-store" }).catch(() => null) : null;
  if (!file?.ok) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(file.body, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" } });
}
