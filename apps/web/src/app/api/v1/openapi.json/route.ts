import { buildOpenApi } from "@/lib/api/spec";

// The OpenAPI 3.1 document, generated from lib/api/spec.ts. Public.
export async function GET(request: Request) {
  const origin = new URL(request.url).origin;
  return new Response(JSON.stringify(buildOpenApi(`${origin}/api/v1`), null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=300",
    },
  });
}
