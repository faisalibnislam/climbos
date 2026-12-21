import { cloud } from "@/server/cloud";
import { token } from "@/server/session";

/** Sessions checked in the last few minutes, so a sidebar of icons asks the backend once. */
const checked = new Map<string, number>();
async function signedIn() {
  const t = await token();
  if (!t) return false;
  if ((checked.get(t) ?? 0) > Date.now()) return true;
  const ok = await cloud("auth.me", { token: t }).then((m) => m.stage === "full").catch(() => false);
  if (ok) { if (checked.size >= 1000) checked.delete(checked.keys().next().value!); checked.set(t, Date.now() + 5 * 60_000); }
  return ok;
}

/** Icons fetched lately, so a sidebar full of sites asks Google once per site. Small, and gone on a restart. */
const kept = new Map<string, { type: string; bytes: ArrayBuffer | null; at: number }>();
const DAY = 86_400_000, MOST = 500;
const HOST = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** A website's icon for the projects list. Only for people signed in, and only real domain names. 404 when it has none. */
export async function GET(_: Request, { params }: { params: Promise<{ host: string }> }) {
  const host = decodeURIComponent((await params).host).toLowerCase().replace(/^www\./, "");
  if (!(await signedIn())) return new Response(null, { status: 401 });
  if (!HOST.test(host)) return new Response(null, { status: 404, headers: { "cache-control": "private, max-age=86400" } });
  let icon = kept.get(host);
  if (!icon || Date.now() - icon.at > DAY) {
    const r = await fetch(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`, { signal: AbortSignal.timeout(5000), cache: "no-store" }).catch(() => null);
    const type = r?.headers.get("content-type") ?? "";
    icon = { type, bytes: r?.ok && type.startsWith("image/") && !type.includes("svg") ? await r.arrayBuffer() : null, at: Date.now() };
    if (kept.size >= MOST) kept.delete(kept.keys().next().value!);
    kept.set(host, icon);
  }
  if (!icon.bytes) return new Response(null, { status: 404, headers: { "cache-control": "private, max-age=86400" } });
  return new Response(icon.bytes, { headers: { "content-type": icon.type, "cache-control": "private, max-age=604800", "x-content-type-options": "nosniff" } });
}
