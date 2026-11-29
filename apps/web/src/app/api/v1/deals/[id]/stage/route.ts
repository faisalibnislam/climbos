import { apiRoute, idParam, parseBody } from "@/lib/api/handler";
import { moveDeal } from "@/lib/api/service";
import { DealStageMove } from "@/lib/api/spec";

export const POST = apiRoute("write:deals", async (ctx, request, route) => {
  const id = await idParam(route.params);
  const { stage } = await parseBody(DealStageMove, request);
  return { body: await moveDeal(ctx, id, stage) };
});
