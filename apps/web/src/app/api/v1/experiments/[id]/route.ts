import { apiRoute, idParam } from "@/lib/api/handler";
import { getExperiment } from "@/lib/api/service";

export const GET = apiRoute("read", async (ctx, _request, route) => ({ body: await getExperiment(ctx, await idParam(route.params)) }));
