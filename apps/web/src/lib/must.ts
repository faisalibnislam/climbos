// Page reads that must not fail quietly. A query error (a timeout, a lost
// connection) used to render as an empty list ("No partners yet"), which looks
// like data loss. `must` throws instead, so the route's error.tsx boundary
// shows "Something went wrong" with a retry, and real empty data still renders
// its empty state.

type Result<T> = { data: T; error: { message?: string; code?: string } | null; count?: number | null };

export class PageDataError extends Error {
  constructor(what: string, cause?: { message?: string; code?: string } | null) {
    super(`Couldn't load ${what}.`, { cause });
    this.name = "PageDataError";
  }
}

/** The rows of a Supabase result, or a thrown error for the error boundary. Null data becomes `fallback`. */
export function must<T, F = T>(res: Result<T | null>, what: string, fallback?: F): T | F {
  if (res.error) throw new PageDataError(what, res.error);
  return (res.data ?? fallback) as T | F;
}

/** Like `must`, for a list: null data becomes []. */
export function mustRows<T>(res: Result<T[] | null>, what: string): T[] {
  return must(res, what, [] as T[]);
}

/** The exact count of a `{ count: "exact", head: true }` query, or a thrown error. */
export function mustCount(res: { error: { message?: string; code?: string } | null; count: number | null }, what: string): number {
  if (res.error) throw new PageDataError(what, res.error);
  return res.count ?? 0;
}
