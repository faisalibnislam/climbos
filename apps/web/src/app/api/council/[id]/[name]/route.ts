import { cloud } from "@/server/cloud";
import { SHOWN } from "@/server/council";
import { token } from "@/server/session";

/** A picture that the Design council looked at. It can be read again under the same name, so the browser asks each day. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; name: string }> }) {
  const { id, name } = await params, t = await token(), team = new URL(request.url).searchParams.get("team");
  if (!t || !team) return new Response(null, { status: 401 });
  if (!SHOWN.test(name)) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  const url = await cloud("council.image", { token: t, team: team as never, uuid: id, name }).catch(() => null), file = url ? await fetch(url, { cache: "no-store" }).catch(() => null) : null;
  if (!file?.ok) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(file.body, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" } });
}
