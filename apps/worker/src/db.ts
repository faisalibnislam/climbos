// Database access for tasks. Everything runs in a short transaction, either
// as Supabase's service_role (bypasses RLS, so every query filters by
// workspace itself) or as a signed-in user (so RLS and the database
// functions' own permission checks apply, exactly as in the web app).
// No driver here (db-pg.ts has the Postgres pool), so the Mac app's background
// window can bundle the tasks.

export interface Queryable {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

/** Runs fn inside one transaction. */
export type Transact = <T>(fn: (q: Queryable) => Promise<T>) => Promise<T>;

export interface Database {
  asService<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  asUser<T>(userId: string, fn: (q: Queryable) => Promise<T>): Promise<T>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

export function createDatabase(transact: Transact): Database {
  return {
    asService: (fn) =>
      transact(async (q) => {
        await q.query("set local role service_role");
        return fn(q);
      }),
    asUser: (userId, fn) => {
      if (!isUuid(userId)) return Promise.reject(new Error("asUser needs a user id"));
      return transact(async (q) => {
        await q.query("set local role authenticated");
        await q.query(
          "select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claims', $2, true)",
          [userId, JSON.stringify({ sub: userId, role: "authenticated" })],
        );
        return fn(q);
      });
    },
  };
}
