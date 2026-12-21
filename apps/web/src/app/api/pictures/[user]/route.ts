import { cloud } from "@/server/cloud";
import { token } from "@/server/session";

/** A person's profile picture, for someone signed in who shares a team with them, or for climbOS staff. Its address changes with the picture. */
export async function GET(request: Request, { params }: { params: Promise<{ user: string }> }) {
  const { user } = await params, t = (await token()) ?? null;
  if (!t) return new Response(null, { status: 401 });
  const url = await cloud("pictures.file", { token: t, user: user as never }).catch(() => null);
  const file = url ? await fetch(url, { cache: "no-store" }).catch(() => null) : null;
  if (!file?.ok) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  const versioned = new URL(request.url).searchParams.has("v");
  return new Response(file.body, { headers: { "content-type": "image/webp", "cache-control": versioned ? "private, max-age=31536000, immutable" : "private, no-cache", "x-content-type-options": "nosniff" } });
}
