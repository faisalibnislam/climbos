// The way from inside Convex to the functions a runner calls. A file of its own, since convex/messages.ts needs only this much and is loaded with every HTTP call.
import { ConvexError } from "convex/values";
import { CloudError } from "../client";
import type { ActionCtx } from "../convex/_generated/server";
import { runner } from "../table";
import type { Cloud } from "./send";

/**
 * The runner's calls to the cloud, made from inside it. They fail the way they do for a runner, so `host` needs to know no difference. Changes go one after the
 * other: a test's visitors all write to its own row and its team's, and Convex refuses changes that meet there. Each takes a few thousandths of a second.
 */
export function calls(ctx: Pick<ActionCtx, "runQuery" | "runMutation">): Cloud {
  let last: Promise<unknown> = Promise.resolve();
  return (async (fn: keyof typeof runner, args: never) => {
    const [kind, ref] = runner[fn];
    try {
      if (kind === "query") return await ctx.runQuery(ref as never, args);
      const change = last.then(() => ctx.runMutation(ref as never, args));
      last = change.catch(() => {});
      return await change;
    } catch (e) {
      if (e instanceof ConvexError) { const d = (typeof e.data === "string" ? JSON.parse(e.data) : e.data) as { code: string; message: string }; throw new CloudError(d.code, d.message); }
      console.error(fn, e instanceof Error ? e.message : e);
      throw new CloudError("server", "climbOS had a problem. Try again in a minute.");
    }
  }) as unknown as Cloud;
}
