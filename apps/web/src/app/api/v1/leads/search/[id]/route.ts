import { apiRoute, idParam } from "@/lib/api/handler";
import { getLeadSearch } from "@/lib/api/service";

export const GET = apiRoute("read", async (ctx, _request, route) => ({ body: await getLeadSearch(ctx, await idParam(route.params)) }));
