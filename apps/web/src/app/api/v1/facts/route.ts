import { apiRoute, parseBody, parseQuery } from "@/lib/api/handler";
import { listFacts, writeFacts } from "@/lib/api/service";
import { FactsQuery, FactsWrite } from "@/lib/api/spec";

export const GET = apiRoute("read", async (ctx, request) => ({ body: await listFacts(ctx, parseQuery(FactsQuery, request)) }));

export const POST = apiRoute("write:facts", async (ctx, request) => ({ body: await writeFacts(ctx, await parseBody(FactsWrite, request)) }));
