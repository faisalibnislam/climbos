import { apiRoute, parseBody, parseQuery } from "@/lib/api/handler";
import { createCompany, listCompanies } from "@/lib/api/service";
import { CompanyCreate, CompanyListQuery } from "@/lib/api/spec";

export const GET = apiRoute("read", async (ctx, request) => ({ body: await listCompanies(ctx, parseQuery(CompanyListQuery, request)) }));

export const POST = apiRoute("write:companies", async (ctx, request) => ({
  status: 201,
  body: await createCompany(ctx, await parseBody(CompanyCreate, request)),
}));
