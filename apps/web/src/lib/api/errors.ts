// Errors for the public API and MCP server, as `{ error: { code, message } }`.
import type { z } from "zod";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export const notFound = (what = "That") => new ApiError(404, "not_found", `${what} wasn't found in this workspace.`);

export function validationError(error: z.ZodError): ApiError {
  const details = error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
  return new ApiError(422, "validation_failed", "Some fields aren't valid.", details);
}

type PgError = { code?: string; message?: string } | null | undefined;

/**
 * Turns a database error into an ApiError. Messages raised by our own
 * functions are written for people, so they're passed through; anything
 * else becomes a generic message.
 */
export function fromDatabase(error: PgError, fallback = "Something went wrong on our side."): ApiError {
  const code = error?.code ?? "";
  const message = error?.message ?? "";
  switch (code) {
    case "23505":
      return new ApiError(409, "conflict", "A record with the same unique value (email or domain) already exists.");
    case "23514":
      return new ApiError(422, "validation_failed", /workspace/i.test(message) ? message : "A value isn't allowed.");
    case "23503":
      return new ApiError(422, "validation_failed", "A linked record doesn't exist.");
    case "22023":
    case "22P02":
    case "22007":
    case "22008":
      return new ApiError(422, "validation_failed", code === "22023" ? message : "A value isn't in the right format.");
    case "P0001":
      return /too many/i.test(message) ? new ApiError(429, "rate_limited", message) : new ApiError(409, "conflict", message);
    case "P0002":
      return new ApiError(404, "not_found", message || "Not found.");
    case "42501":
      return new ApiError(403, "forbidden", message || "Not allowed.");
    default:
      return new ApiError(500, "internal_error", fallback);
  }
}

export function errorBody(e: ApiError) {
  return { error: { code: e.code, message: e.message, ...(e.details === undefined ? {} : { details: e.details }) } };
}
