import { isFace } from "@climbos/engine";
import { faceFile } from "@/server/faces";

/** A visitor's picture from climbOS's own address, for every page that shows one. It never changes, so browsers and the network in front of climbOS keep it. */
export async function GET(_: Request, { params }: { params: Promise<{ size: string; file: string }> }) {
  const { size, file } = await params, id = /^(\d{5})\.webp$/.exec(file)?.[1];
  if (!id || (size !== "128" && size !== "512") || !isFace(id)) return new Response(null, { status: 404 });
  const bytes = await faceFile(id, size === "512" ? 512 : 128);
  if (!bytes) return new Response(null, { status: 502, headers: { "cache-control": "no-store" } });
  return new Response(bytes, { headers: { "content-type": "image/webp", "cache-control": "public, max-age=31536000, immutable", "cdn-cache-control": "public, max-age=31536000", "x-content-type-options": "nosniff" } });
}
