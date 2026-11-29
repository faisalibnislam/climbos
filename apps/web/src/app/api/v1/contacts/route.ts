import { apiRoute, parseBody, parseQuery } from "@/lib/api/handler";
import { createContact, listContacts } from "@/lib/api/service";
import { ContactCreate, ContactListQuery } from "@/lib/api/spec";

export const GET = apiRoute("read", async (ctx, request) => ({ body: await listContacts(ctx, parseQuery(ContactListQuery, request)) }));

export const POST = apiRoute("write:contacts", async (ctx, request) => ({
  status: 201,
  body: await createContact(ctx, await parseBody(ContactCreate, request)),
}));
