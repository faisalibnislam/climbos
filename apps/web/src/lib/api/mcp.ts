import "server-only";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { hasScope, requireScope, type ApiContext } from "./auth";
import { ApiError } from "./errors";
import * as svc from "./service";
import { API_VERSION, CompanyListQuery, ContactCreate, ContactListQuery, DealListQuery, ExperimentsQuery, FactsQuery, LeadSearchCreate, PlanItemsQuery, type Scope } from "./spec";

// The climbOS MCP server: the public API's operations as tools, for Claude,
// ChatGPT and other assistants. Built per request for one API key; tools the
// key's scopes don't allow aren't listed. Changes that leave climbOS
// (sending, publishing, spending) are not available here.

type ToolResult = CallToolResult;

const ok = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });
const fail = (e: unknown): ToolResult => ({
  isError: true,
  content: [{ type: "text", text: e instanceof ApiError ? `${e.code}: ${e.message}` : "Something went wrong on our side." }],
});

export function buildMcpServer(ctx: ApiContext): McpServer {
  const server = new McpServer(
    { name: "climbos", title: "climbOS", version: API_VERSION },
    {
      instructions:
        "climbOS holds one small business's growth data: CRM contacts and companies, a deal pipeline, daily metrics from connected tools (analytics, store, ads), a ranked growth plan and experiments. All tools act on the single workspace the API key belongs to. Only add contacts the business has a lawful reason to hold, and record where consent came from.",
    },
  );

  const tool = <S extends z.ZodObject>(
    name: string,
    scope: Scope,
    config: { title: string; description: string; inputSchema: S; readOnly: boolean },
    run: (input: z.output<S>) => Promise<unknown>,
  ) => {
    if (!hasScope(ctx, scope)) return;
    // registerTool's generic callback type can't be inferred through our own generic; the input is re-validated below.
    const register = server.registerTool.bind(server) as unknown as (
      name: string,
      config: Record<string, unknown>,
      cb: (input: unknown) => Promise<ToolResult>,
    ) => void;
    register(
      name,
      {
        title: config.title,
        description: config.description,
        inputSchema: config.inputSchema,
        annotations: { readOnlyHint: config.readOnly, destructiveHint: false, idempotentHint: config.readOnly, openWorldHint: false },
      },
      async (input: unknown) => {
        try {
          requireScope(ctx, scope);
          const parsed = config.inputSchema.safeParse(input ?? {});
          if (!parsed.success) throw new ApiError(422, "validation_failed", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
          return ok(await run(parsed.data as z.output<S>));
        } catch (e) {
          return fail(e);
        }
      },
    );
  };

  tool(
    "search_contacts",
    "read",
    {
      title: "Search contacts",
      description:
        "Find people in the CRM by name or email (`q`), exact `email`, or `company_id`. Newest first, up to `limit` (default 25). Each contact shows its consent basis and whether it is on the do-not-contact list (`suppressed`). Pass `next_cursor` back as `cursor` for more.",
      inputSchema: ContactListQuery,
      readOnly: true,
    },
    (q) => svc.listContacts(ctx, q),
  );

  tool(
    "search_companies",
    "read",
    {
      title: "Search companies",
      description: "Find companies (leads and customers) by name or domain (`q`) or exact `domain`. Newest first, with `next_cursor` for more.",
      inputSchema: CompanyListQuery,
      readOnly: true,
    },
    (q) => svc.listCompanies(ctx, q),
  );

  tool(
    "add_contact",
    "write:contacts",
    {
      title: "Add a contact",
      description:
        "Adds one person to the CRM. Needs a name, email or phone. Use consent `none` unless the person opted in, is a customer, or there is a legitimate business interest, and then say where it came from in `consent_source`. Consumers need `opted_in` or `customer`. Emails on the do-not-contact list are refused. Adding a contact does not email them.",
      inputSchema: ContactCreate.extend({}),
      readOnly: false,
    },
    (input) => svc.createContact(ctx, input),
  );

  tool(
    "list_deals",
    "read",
    {
      title: "List deals",
      description: "Lists deals in the sales pipeline (stages: lead, qualified, booked, won, lost), newest first. Filter by `stage`, `contact_id` or `company_id`. Values are in minor units (pence, cents).",
      inputSchema: DealListQuery,
      readOnly: true,
    },
    (q) => svc.listDeals(ctx, q),
  );

  tool(
    "get_metrics",
    "read",
    {
      title: "Get metrics",
      description:
        "Daily business numbers (sessions, clicks, orders, revenue and so on) from connected sources such as Google Analytics, Search Console, Shopify, Stripe or the API. Returns totals per metric over the range plus the daily rows. Defaults to the last 30 days. Filter by `metric` (e.g. `revenue`) or `source`.",
      inputSchema: FactsQuery,
      readOnly: true,
    },
    async (q) => {
      const page = await svc.listFacts(ctx, q);
      return { totals: svc.summariseFacts(page.data), days: page.data, next_cursor: page.next_cursor };
    },
  );

  tool(
    "list_plan_items",
    "read",
    {
      title: "List growth plan items",
      description: "The workspace's growth plan: ranked actions (highest first) with why they matter, steps, effort, expected impact and evidence from the site audit. Filter by `status` (suggested, accepted, dismissed, done) or `module`.",
      inputSchema: PlanItemsQuery,
      readOnly: true,
    },
    (q) => svc.listPlanItems(ctx, q),
  );

  tool(
    "list_experiments",
    "read",
    {
      title: "List experiments",
      description: "A/B tests and other experiments with their hypothesis, metric, status (draft, running, stopped) and final decision.",
      inputSchema: ExperimentsQuery,
      readOnly: true,
    },
    (q) => svc.listExperiments(ctx, q),
  );

  tool(
    "start_lead_search",
    "write:leads",
    {
      title: "Start a lead search",
      description:
        "Starts a background search for local businesses from OpenStreetMap and Overture Maps Places, e.g. category `dentist` in place `Leeds, UK`. Returns a search with an `id`; call `get_lead_search` until its status is `done`. Results are not added to the CRM automatically.",
      inputSchema: LeadSearchCreate.extend({}),
      readOnly: false,
    },
    (input) => svc.startLeadSearch(ctx, input),
  );

  tool(
    "get_lead_search",
    "read",
    {
      title: "Get a lead search",
      description: "Status and, when done, the businesses found by a lead search started with `start_lead_search`.",
      inputSchema: z.object({ id: z.uuid().meta({ description: "The search id from start_lead_search." }) }),
      readOnly: true,
    },
    (input) => svc.getLeadSearch(ctx, input.id),
  );

  return server;
}
