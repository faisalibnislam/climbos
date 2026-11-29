import { apiRoute, parseBody, parseQuery } from "@/lib/api/handler";
import { createDeal, listDeals } from "@/lib/api/service";
import { DealCreate, DealListQuery } from "@/lib/api/spec";

export const GET = apiRoute("read", async (ctx, request) => ({ body: await listDeals(ctx, parseQuery(DealListQuery, request)) }));

export const POST = apiRoute("write:deals", async (ctx, request) => ({
  status: 201,
  body: await createDeal(ctx, await parseBody(DealCreate, request)),
}));
