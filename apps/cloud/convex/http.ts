import { httpRouter, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { httpAction, type ActionCtx } from "./_generated/server";
import { allow, receive } from "./askFiles";
import { env, same, signWebhook } from "./lib";
import { messages } from "./messages";
import { runner, web } from "../table";

const http = httpRouter();
type Table = Record<string, readonly ["query" | "mutation" | "action", FunctionReference<"query" | "mutation" | "action", "internal">]>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function call(ctx: ActionCtx, request: Request, secret: string, table: Table) {
  if (!same(request.headers.get("authorization") ?? "", `Bearer ${secret}`)) return json({ error: { code: "unauthorized", message: "Unauthorized" } }, 401);
  const { fn, args } = (await request.json()) as { fn: string; args: Record<string, unknown> };
  const entry = Object.hasOwn(table, fn) ? table[fn] : undefined;
  if (!entry) return json({ error: { code: "unknown", message: "Unknown function" } }, 404);
  try {
    const [kind, ref] = entry;
    const value = kind === "query" ? await ctx.runQuery(ref as FunctionReference<"query", "internal">, args)
      : kind === "mutation" ? await ctx.runMutation(ref as FunctionReference<"mutation", "internal">, args)
      : await ctx.runAction(ref as FunctionReference<"action", "internal">, args);
    return json({ value: value ?? null });
  } catch (e) {
    if (e instanceof ConvexError) return json({ error: typeof e.data === "string" ? JSON.parse(e.data) : e.data }, 400);
    const message = e instanceof Error ? e.message : "";
    if (/ArgumentValidationError|Value does not match validator/.test(message)) return json({ error: { code: "invalid", message: "Something in that request isn’t right." } }, 400);
    console.error(fn, message);
    return json({ error: { code: "server", message: "climbOS had a problem. Try again in a minute." } }, 500);
  }
}

http.route({ path: "/rpc/web", method: "POST", handler: httpAction((ctx, r) => call(ctx, r, env("WEB_SECRET"), web)) });
http.route({ path: "/rpc/runner", method: "POST", handler: httpAction((ctx, r) => call(ctx, r, env("RUNNER_SECRET"), runner)) });

/** Requests to Claude, for a person or for a test on a Mac. The caller's own token or lease is what lets it in, not a secret of ours. */
http.route({ path: "/v1/messages", method: "POST", handler: messages });

/** A file for an audit request. Its address is good for that one file, once. */
http.route({ pathPrefix: "/files/", method: "PUT", handler: receive });
http.route({ pathPrefix: "/files/", method: "OPTIONS", handler: allow });

/** Orders from Polar. https://polar.sh/docs/integrate/webhooks/delivery */
http.route({
  path: "/polar", method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await request.text();
    const id = request.headers.get("webhook-id") ?? "", at = Number(request.headers.get("webhook-timestamp")), given = (request.headers.get("webhook-signature") ?? "").split(" ");
    if (!id || !Number.isFinite(at) || Math.abs(Date.now() / 1000 - at) > 300) return json({}, 401);
    const right = await signWebhook(env("POLAR_WEBHOOK_SECRET"), id, at, body);
    if (!given.some((g) => same(g, right))) return json({}, 401);
    const event = JSON.parse(body) as { type: string; data: { id: string; product_id?: string; paid?: boolean; status?: string; net_amount?: number; refunded_amount?: number; metadata?: { team?: string; auto?: string; credits?: string } } };
    if (["order.paid", "order.updated", "order.refunded"].includes(event.type)) {
      const o = event.data;
      await ctx.runMutation(internal.credits.polarOrder, {
        order: o.id, product: o.product_id ?? "", team: String(o.metadata?.team ?? ""), paid: o.net_amount ?? 0, refunded: o.refunded_amount ?? 0,
        isPaid: event.type === "order.paid" || o.paid === true, auto: o.metadata?.auto === "yes", ...(Number(o.metadata?.credits) > 0 ? { credits: Number(o.metadata!.credits) } : {}),
      });
    }
    return json({});
  }),
});

export default http;
