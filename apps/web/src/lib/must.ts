// Page reads that must not fail quietly. A query error (a timeout, a lost
// connection) used to render as an empty list ("No partners yet"), which looks
// like data loss. `must` throws instead, so the route's error.tsx boundary
// shows "Something went wrong" with a retry, and real empty data still renders
// its empty state.

type DbError = { message?: string; code?: string } | null;

export class PageDataError extends Error {
  constructor(what: string, cause?: DbError) {
    super(`Couldn't load ${what}.`, { cause });
    this.name = "PageDataError";
  }
}

/** The data of a Supabase result, or a thrown error for the error boundary. With `fallback`, null data becomes it. */
export function must<T>(res: { data: T; error: DbError }, what: string): T;
export function must<T, F>(res: { data: T; error: DbError }, what: string, fallback: F): NonNullable<T> | F;
export function must<T, F>(res: { data: T; error: DbError }, what: string, fallback?: F): T | F {
  if (res.error) throw new PageDataError(what, res.error);
  return res.data ?? (fallback as F);
}

/** Like `must`, for a list: null data becomes []. */
export function mustRows<T>(res: { data: T[] | null; error: DbError }, what: string): T[] {
  if (res.error) throw new PageDataError(what, res.error);
  return res.data ?? [];
}

/** The exact count of a `{ count: "exact", head: true }` query, or a thrown error. */
export function mustCount(res: { error: DbError; count: number | null }, what: string): number {
  if (res.error) throw new PageDataError(what, res.error);
  return res.count ?? 0;
}
