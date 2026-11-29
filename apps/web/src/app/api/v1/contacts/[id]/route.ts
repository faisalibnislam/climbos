import { apiRoute, idParam, parseBody } from "@/lib/api/handler";
import { getContact, updateContact } from "@/lib/api/service";
import { ContactUpdate } from "@/lib/api/spec";

export const GET = apiRoute("read", async (ctx, _request, route) => ({ body: await getContact(ctx, await idParam(route.params)) }));

export const PATCH = apiRoute("write:contacts", async (ctx, request, route) => {
  const id = await idParam(route.params);
  return { body: await updateContact(ctx, id, await parseBody(ContactUpdate, request)) };
});
