import { apiRoute, parseQuery } from "@/lib/api/handler";
import { listPlanItems } from "@/lib/api/service";
import { PlanItemsQuery } from "@/lib/api/spec";

export const GET = apiRoute("read", async (ctx, request) => ({ body: await listPlanItems(ctx, parseQuery(PlanItemsQuery, request)) }));
