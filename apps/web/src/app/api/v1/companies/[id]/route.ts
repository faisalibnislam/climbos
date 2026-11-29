import { apiRoute, idParam } from "@/lib/api/handler";
import { getCompany } from "@/lib/api/service";

export const GET = apiRoute("read", async (ctx, _request, route) => ({ body: await getCompany(ctx, await idParam(route.params)) }));
