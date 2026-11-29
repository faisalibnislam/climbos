// Errors for the public API and MCP server, as `{ error: { code, message } }`.
import type { z } from "zod";
import { userMessage } from "../db-errors";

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
 * functions are written for people, so they're passed through (see
 * userMessage); anything else, including whether a record exists in another
 * workspace, becomes a fixed message.
 */
export function fromDatabase(error: PgError, fallback = "Something went wrong on our side."): ApiError {
  const code = error?.code ?? "";
  const message = error?.message ?? "";
  switch (code) {
    case "23505":
      return new ApiError(409, "conflict", "A record with the same unique value (email or domain) already exists.");
    case "23514":
      // "That company belongs to another workspace." would confirm the id exists elsewhere:
      // answer exactly as for a missing record.
      return /workspace/i.test(message)
        ? new ApiError(422, "validation_failed", "A linked record doesn't exist.")
        : new ApiError(422, "validation_failed", "A value isn't allowed.");
    case "23503":
      return new ApiError(422, "validation_failed", "A linked record doesn't exist.");
    case "22023":
    case "22P02":
    case "22007":
    case "22008":
      return new ApiError(422, "validation_failed", code === "22023" ? userMessage(error, "A value isn't valid.") : "A value isn't in the right format.");
    case "P0001":
      return /too many/i.test(message) ? new ApiError(429, "rate_limited", userMessage(error, "Too many requests.")) : new ApiError(409, "conflict", userMessage(error, "That conflicts with the current state."));
    case "P0002":
      return new ApiError(404, "not_found", userMessage(error, "Not found."));
    case "42501":
      return new ApiError(403, "forbidden", userMessage(error, "Not allowed."));
    default:
      return new ApiError(500, "internal_error", fallback);
  }
}

export function errorBody(e: ApiError) {
  return { error: { code: e.code, message: e.message, ...(e.details === undefined ? {} : { details: e.details }) } };
}
