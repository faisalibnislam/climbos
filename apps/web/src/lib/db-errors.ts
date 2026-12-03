// Turns a database error into text that is safe to show a customer. Messages our
// own functions raise on purpose (P0001, P0002, 22023, 42501) are written for
// people and pass through; anything else (constraint names, table names, RLS
// wording, or whether a record exists in another workspace) becomes `fallback`.

import { currentRoleWording } from "./role-wording";

type DbError = { code?: string; message?: string } | null | undefined;

const OWN_CODES = new Set(["P0001", "P0002", "22023", "42501"]);
const LEAKY = /another workspace|row-level security|permission denied|violates|relation |column |constraint|function |schema /i;

export function userMessage(error: DbError, fallback: string): string {
  const message = error?.message?.trim() ?? "";
  if (!error?.code || !OWN_CODES.has(error.code) || !message || message.length > 240 || LEAKY.test(message)) return fallback;
  return currentRoleWording(message);
}
