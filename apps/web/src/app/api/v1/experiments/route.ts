import { apiRoute, parseQuery } from "@/lib/api/handler";
import { listExperiments } from "@/lib/api/service";
import { ExperimentsQuery } from "@/lib/api/spec";

export const GET = apiRoute("read", async (ctx, request) => ({ body: await listExperiments(ctx, parseQuery(ExperimentsQuery, request)) }));
