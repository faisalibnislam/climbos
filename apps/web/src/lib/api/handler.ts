import "server-only";
import { randomUUID } from "node:crypto";
import { unstable_rethrow } from "next/navigation";
import type { z } from "zod";
import { authenticate, rateHeaders, requireScope, type ApiContext } from "./auth";
import { ApiError, errorBody, validationError } from "./errors";
import type { Scope } from "./spec";

// Wraps a /api/v1 route handler: authenticates the key, counts the request,
// checks the scope, parses the query or body with the spec's schemas, and
// turns every failure into a JSON error. Responses are never cached.

const MAX_BODY = 512 * 1024;

export type RouteContext = { params: Promise<Record<string, string>> };
type Handler = (ctx: ApiContext, request: Request, route: RouteContext) => Promise<{ status?: number; body: unknown }>;
const NO_PARAMS: RouteContext = { params: Promise.resolve({}) };

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export function apiRoute(scope: Scope, handler: Handler) {
  return async (request: Request, route: RouteContext = NO_PARAMS): Promise<Response> => {
    const requestId = `req_${randomUUID().replace(/-/g, "")}`;
    let ctx: ApiContext | undefined;
    try {
      ctx = await authenticate(request);
      requireScope(ctx, scope);
      const out = await handler(ctx, request, route);
      return json(out.body, out.status ?? 200, { ...rateHeaders(ctx.rate), "x-request-id": requestId });
    } catch (e) {
      // Let Next's own control-flow errors (dynamic bail-out during prerender) through.
      unstable_rethrow(e);
      const err = e instanceof ApiError ? e : new ApiError(500, "internal_error", "Something went wrong on our side.");
      if (!(e instanceof ApiError)) console.error("api error", requestId, e);
      const rate = ctx?.rate ?? (e as { rate?: ApiContext["rate"] }).rate;
      const headers: Record<string, string> = { ...rateHeaders(rate), "x-request-id": requestId };
      if (err.status === 429 && rate) headers["retry-after"] = headers["RateLimit-Reset"] ?? "60";
      if (err.status === 401) headers["www-authenticate"] = 'Bearer realm="climbOS API"';
      return json(errorBody(err), err.status, headers);
    }
  };
}

export function parseQuery<S extends z.ZodType>(schema: S, request: Request): z.output<S> {
  const params = Object.fromEntries(new URL(request.url).searchParams.entries());
  const parsed = schema.safeParse(params);
  if (!parsed.success) throw validationError(parsed.error);
  return parsed.data;
}

export async function parseBody<S extends z.ZodType>(schema: S, request: Request): Promise<z.output<S>> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
    throw new ApiError(415, "unsupported_media_type", "Send JSON with \"Content-Type: application/json\".");
  }
  const text = await request.text();
  if (text.length > MAX_BODY) throw new ApiError(413, "too_large", "The request body is too large.");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "The request body isn't valid JSON.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw validationError(parsed.error);
  return parsed.data;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reads a uuid path parameter; anything else is a 404. */
export async function idParam(params: Promise<Record<string, string>>, name = "id"): Promise<string> {
  const v = (await params)[name];
  if (!v || !UUID.test(v)) throw new ApiError(404, "not_found", "Not found.");
  return v.toLowerCase();
}
