import type { ActionContext, ActionDef } from "../types";

/** Declares an action (keeps the param and output types together). */
export const defineAction = <P, O>(def: ActionDef<P, O>): ActionDef<P, O> => def;

/** The convention for steps that produce companies: ranked company ids. */
export type CompaniesOutput = { companyIds: string[] };

/** Reads an earlier step's output, or fails with a plain message. */
export function outputOf<T>(ctx: ActionContext, stepId: string): T {
  if (!(stepId in ctx.outputs)) throw new Error(`An earlier step (${stepId}) has no result yet.`);
  return ctx.outputs[stepId] as T;
}

/** Plural helper for summaries: "1 company", "3 companies". */
export const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "a", "b" and "c" with quotes. */
export const quoted = (xs: readonly string[]) => xs.map((x) => `“${x}”`).join(", ");

/** "Austin, Dallas and Houston". */
export function joined(xs: readonly string[]): string {
  if (xs.length <= 1) return xs[0] ?? "";
  return `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

/** Runs fn over items, at most `n` at a time, in order of results. */
export async function mapLimit<T, R>(items: readonly T[], n: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}
