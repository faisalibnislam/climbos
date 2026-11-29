import { apiRoute } from "@/lib/api/handler";

export const GET = apiRoute("read", async (ctx) => ({
  body: {
    workspace: { id: ctx.workspaceId, slug: ctx.workspaceSlug },
    key: { id: ctx.keyId, scopes: ctx.scopes, rate_limit_per_minute: ctx.rate.limit },
  },
}));
