// A test's report: the engine's JSON, up to 0.7 MB. It has a row of its own, so a test in a list, in line or on a lease is a small row.
// Tests saved before 2026-12-22 still hold it themselves; it moves out the next time their report is saved. Always read it through here.
import type { PaginationResult } from "convex/server";
import { getDocumentSize, type GenericId } from "convex/values";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

const rowOf = (ctx: Pick<QueryCtx, "db">, run: Id<"runs">) => ctx.db.query("bodies").withIndex("by_run", (q) => q.eq("run", run)).unique();

export async function bodyOf(ctx: Pick<QueryCtx, "db">, run: Pick<Doc<"runs">, "_id" | "body">): Promise<string> {
  const body = run.body ?? (await rowOf(ctx, run._id))?.body;
  // Every test has one from its start, so this is a fault. What reads it goes on without it.
  if (body === undefined) console.error(`Test ${run._id} has no report`);
  return body ?? "{}";
}
/** Keeps a test's report. Whoever calls it also takes `body` off the test's own row, with `body: undefined` in what it saves there. */
export async function keepBody(ctx: MutationCtx, run: Id<"runs">, body: string) {
  const row = await rowOf(ctx, run);
  if (row) await ctx.db.patch(row._id, { body }); else await ctx.db.insert("bodies", { run, body });
}
/** Changes a test's report, read once. Gives back the report it found. Convex reads a row again to change it, so for a read limit it counts twice. */
export async function changeBody(ctx: MutationCtx, run: Doc<"runs">, change: (body: string) => string): Promise<string> {
  const row = run.body === undefined ? await rowOf(ctx, run._id) : null;
  if (!row) { const body = await bodyOf(ctx, run); await keepBody(ctx, run._id, change(body)); return body; } // an older test holds its own
  await ctx.db.patch(row._id, { body: change(row.body) });
  return row.body;
}
export async function eraseBody(ctx: MutationCtx, run: Id<"runs">) {
  const row = await rowOf(ctx, run);
  if (row) await ctx.db.delete(row._id);
}

/**
 * What one function may still read of tests, in bytes. Convex stops it at 16.8 MB. Older tests can be 0.7 MB each, so a list ends
 * when this is used up and says `more`: older ones were left out. The row that crosses it is read too.
 */
export type Budget = { left: number; more: boolean };
export const budget = (left = 9_000_000): Budget => ({ left, more: false });
export function spend(b: Budget, ...docs: (Parameters<typeof getDocumentSize>[0] | null | undefined)[]) { for (const d of docs) if (d) b.left -= getDocumentSize(d); }

/** What one step of erasing may still take: rows, and their bytes, which count twice because Convex reads a row again to delete it. */
export type Room = { rows: number; bytes: number };
export const room = (): Room => ({ rows: 2000, bytes: 5_000_000 });
/** Deletes these rows while there is room. True once none are left. The row that crosses the end goes too. */
export async function clear(ctx: MutationCtx, left: Room, list: AsyncIterable<{ _id: GenericId<TableNames> }>): Promise<boolean> {
  for await (const row of list) {
    if (left.rows <= 0 || left.bytes <= 0) return false;
    left.rows--; left.bytes -= getDocumentSize(row as never);
    await ctx.db.delete(row._id as Id<TableNames>);
  }
  return true;
}

/**
 * Whether a team has as many of these rows as it may have, for a ceiling no real team meets. It reads no further than that, and stops where the rows are so
 * large that no function could read them all: a list of them would break first.
 */
export async function full(list: AsyncIterable<{ _id: GenericId<TableNames> }>, most: number, bytes = 12_000_000): Promise<boolean> {
  let rows = 0;
  for await (const row of list) if (++rows >= most || (bytes -= getDocumentSize(row as never)) <= 0) return true;
  return false;
}

/** At most `rows` rows, in order, while the budget lasts. */
export async function some<T extends Doc<"runs">>(b: Budget, list: AsyncIterable<T>, rows: number): Promise<T[]> {
  const out: T[] = [];
  if (b.left <= 0) { b.more = true; return out; }
  for await (const row of list) {
    if (out.length >= rows || b.left <= 0) { b.more = true; break; }
    spend(b, row);
    out.push(row);
  }
  return out;
}
/** The first row that fits, among at most `rows` of them. "cut" when the budget ended first: look on in parts, with `inPart`. */
export async function firstOf<T extends Doc<"runs">>(b: Budget, list: AsyncIterable<T>, rows: number, fits: (row: T) => boolean): Promise<T | "cut" | undefined> {
  let n = 0;
  for await (const row of list) {
    if (n++ >= rows) return undefined;
    if (b.left <= 0) return "cut";
    spend(b, row);
    if (fits(row)) return row;
  }
  return undefined;
}
/** How many tests one part reads, 0.7 MB each at most. */
export const PART = 5;
/** The same search over one page of the list, `looked` tests in: the row that fits, or where the next part starts. */
export function inPart<T extends Doc<"runs">>(page: PaginationResult<T>, looked: number, rows: number, fits: (row: T) => boolean): { row?: T; next: { cursor: string; looked: number } | null } {
  const row = page.page.slice(0, rows - looked).find(fits), so = looked + page.page.length;
  return { row, next: row || page.isDone || so >= rows ? null : { cursor: page.continueCursor, looked: so } };
}
