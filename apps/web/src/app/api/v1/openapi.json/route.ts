import { cacheLife } from "next/cache";
import { buildOpenApi } from "@/lib/api/spec";
import { appOrigin } from "@/lib/app-url";

// The OpenAPI 3.1 document, generated from lib/api/spec.ts. Public.
// Built once per origin and cached: it only changes with a deployment.
async function spec(origin: string): Promise<string> {
  "use cache";
  cacheLife("days");
  return JSON.stringify(buildOpenApi(`${origin}/api/v1`), null, 2);
}

export async function GET() {
  // The server address comes from APP_URL, not the request's Host header, which
  // could otherwise be cached (public, 5 minutes) pointing API clients elsewhere.
  return new Response(await spec(appOrigin()), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=300",
      "cdn-cache-control": "public, max-age=3600, stale-while-revalidate=86400",
    },
  });
}
