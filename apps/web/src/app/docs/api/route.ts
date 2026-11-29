// API reference at /docs/api, rendered by Scalar (MIT, @scalar/api-reference
// pinned in package.json, served from /docs/api/scalar.js) from the OpenAPI
// document at /api/v1/openapi.json. A plain HTML page so Scalar owns the
// whole document.
import { SCALAR_VERSION } from "./scalar-version";

const SCALAR = `/docs/api/scalar.js?v=${SCALAR_VERSION}`;

const PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>climbOS API reference</title>
  <meta name="description" content="REST API and MCP server for climbOS: contacts, companies, deals, metrics, growth plan and experiments." />
  <link rel="icon" href="/icon.svg" />
  <style>body { margin: 0; }</style>
</head>
<body>
  <div id="app"></div>
  <script src="${SCALAR}"></script>
  <script>
    Scalar.createApiReference("#app", {
      url: "/api/v1/openapi.json",
      metaData: { title: "climbOS API reference" },
      withDefaultFonts: false,
      showDeveloperTools: "never",
      hideClientButton: false,
      defaultHttpClient: { targetKey: "shell", clientKey: "curl" },
      authentication: { preferredSecurityScheme: "apiKey" },
    });
  </script>
</body>
</html>`;

export async function GET() {
  return new Response(PAGE, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
      // Vercel's edge keeps it for a day (each deployment starts a fresh cache).
      "cdn-cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
    },
  });
}
