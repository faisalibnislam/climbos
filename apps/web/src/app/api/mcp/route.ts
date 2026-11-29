import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticate, rateHeaders } from "@/lib/api/auth";
import { BodyTooLarge, readCappedText } from "@/lib/api/body-limit";
import { ApiError, errorBody } from "@/lib/api/errors";
import { json } from "@/lib/api/handler";
import { buildMcpServer } from "@/lib/api/mcp";

// climbOS MCP server over Streamable HTTP, stateless: every request carries
// the workspace API key ("Authorization: Bearer cos_..."), and a fresh
// server is built for that key. Responses are plain JSON (no SSE stream).

const MAX_BODY_BYTES = 256 * 1024;

async function handle(request: Request): Promise<Response> {
  let rate: Parameters<typeof rateHeaders>[0];
  try {
    const ctx = await authenticate(request);
    rate = ctx.rate;
    // MCP messages are small JSON-RPC calls; refuse anything past the cap before parsing.
    let body: string;
    try {
      body = await readCappedText(request, MAX_BODY_BYTES);
    } catch (e) {
      if (e instanceof BodyTooLarge) throw new ApiError(413, "payload_too_large", "The request body is too large.");
      throw e;
    }
    const capped = new Request(request.url, { method: request.method, headers: request.headers, body: request.method === "POST" ? body : undefined });
    const server = buildMcpServer(ctx);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    try {
      const response = await transport.handleRequest(capped);
      const headers = new Headers(response.headers);
      for (const [k, v] of Object.entries(rateHeaders(rate))) headers.set(k, v);
      headers.set("cache-control", "no-store");
      const body = await response.arrayBuffer();
      return new Response(response.status === 204 || response.status === 202 ? null : body, { status: response.status, headers });
    } finally {
      await server.close().catch(() => {});
    }
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(500, "internal_error", "Something went wrong on our side.");
    if (!(e instanceof ApiError)) console.error("mcp error", e);
    const headers: Record<string, string> = rateHeaders(rate ?? (e as { rate?: typeof rate }).rate);
    if (err.status === 401) headers["www-authenticate"] = 'Bearer realm="climbOS MCP"';
    if (err.status === 429) headers["retry-after"] = headers["RateLimit-Reset"] ?? "60";
    return json(errorBody(err), err.status, headers);
  }
}

export const POST = handle;

// Stateless: there is no stream to open with GET and no session to DELETE.
export async function GET() {
  return json({ error: { code: "method_not_allowed", message: "Send MCP requests with POST." } }, 405, { allow: "POST" });
}
export const DELETE = GET;
