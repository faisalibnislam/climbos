import { apiRoute, parseBody } from "@/lib/api/handler";
import { startLeadSearch } from "@/lib/api/service";
import { LeadSearchCreate } from "@/lib/api/spec";

export const POST = apiRoute("write:leads", async (ctx, request) => ({
  status: 202,
  body: await startLeadSearch(ctx, await parseBody(LeadSearchCreate, request)),
}));
