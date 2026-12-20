// The visits script of one website: /v/KEY.js. The key is in the page's source, so it's no secret. Where visits come from is checked when they arrive.
import { cloud, CloudError, site } from "@/server/cloud";
import { visitsScript } from "@/server/visits";

const js = (body: string, status: number, age: number) => new Response(body, { status, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": age ? `public, max-age=${age}, stale-while-revalidate=86400` : "no-store", "cross-origin-resource-policy": "cross-origin" } });
export async function GET(_: Request, { params }: { params: Promise<{ site: string }> }) {
  const key = /^([\w-]{10,40})\.js$/.exec((await params).site)?.[1];
  if (!key) return js("", 404, 300);
  try {
    const s = await cloud("traffic.script", { key });
    return s ? js(visitsScript({ key: s.key, url: site(), ask: s.ask, words: s.words }), 200, 300) : js("", 404, 300);
  } catch (e) { return js("", e instanceof CloudError ? 503 : 500, 0); }
}
