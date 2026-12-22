// Pretend accounts at Google and Meta, for tests and previews. With CONNECT_FAKE=1 the cloud answers from here and asks nobody.
import * as gmail from "./gmail";
import * as googleAds from "./googleAds";
import * as meta from "./meta";
import * as oauth from "./oauth";

export function fakeFetch(url: string, init: RequestInit = {}): Response {
  const at = new URL(url);
  for (const { answer } of [oauth, gmail, googleAds, meta]) {
    const r = answer(at, init);
    if (r) return r;
  }
  return new Response(JSON.stringify({ error: { code: 404, status: "NOT_FOUND" } }), { status: 404, headers: { "content-type": "application/json" } });
}
