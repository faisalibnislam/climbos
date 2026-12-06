// The public API's single source of truth: scopes, event types, request and
// response schemas, and the list of operations. Route handlers and the MCP
// server validate with these schemas, and the OpenAPI 3.1 document served at
// /api/v1/openapi.json is generated from them.
import { z } from "zod";

export const API_VERSION = "1.0.0";

// Keep in sync with public.valid_api_scopes() in supabase/migrations/20261129190000_api.sql.
export const API_SCOPES = ["read", "write:contacts", "write:companies", "write:deals", "write:facts", "write:leads"] as const;
export type Scope = (typeof API_SCOPES)[number];
export const SCOPE_LABELS: Record<Scope, string> = {
  read: "Read contacts, companies, deals, metrics, plan items and experiments",
  "write:contacts": "Add and update contacts",
  "write:companies": "Add companies",
  "write:deals": "Add deals and move them between stages",
  "write:facts": "Write daily metrics (source \"api\")",
  "write:leads": "Start lead searches",
};

// Keep in sync with public.valid_webhook_events().
export const WEBHOOK_EVENTS = [
  "contact.created",
  "deal.stage_changed",
  "outreach.email_sent",
  "outreach.reply_received",
  "outreach.lead_interested",
  "outreach.bounced",
  "outreach.unsubscribed",
  "outreach.person_added",
  "outreach.reply_labelled",
  "outreach.meeting_booked",
  "outreach.campaign_started",
  "outreach.campaign_finished",
  "task.completed",
  "lead.status_changed",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
export const WEBHOOK_EVENT_LABELS: Record<WebhookEvent, string> = {
  "contact.created": "A contact was added",
  "deal.stage_changed": "A deal moved to another stage",
  "outreach.email_sent": "An outreach email was sent",
  "outreach.reply_received": "Someone replied to outreach",
  "outreach.lead_interested": "A reply was marked Interested",
  "outreach.bounced": "An outreach email bounced",
  "outreach.unsubscribed": "Someone unsubscribed from outreach",
  "outreach.person_added": "Someone was added to a campaign",
  "outreach.reply_labelled": "A reply got a label",
  "outreach.meeting_booked": "A reply was marked Meeting booked",
  "outreach.campaign_started": "A campaign was approved and started",
  "outreach.campaign_finished": "Everyone in a campaign is done",
  "task.completed": "A task was marked done",
  "lead.status_changed": "A lead status changed",
};

/** The stages every pipeline starts with. Teams can rename them and add their own (G13), so a stage is any stage key. */
export const DEAL_STAGES = ["lead", "qualified", "booked", "won", "lost"] as const;
const DealStage = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/)
  .meta({ description: `A stage key: ${DEAL_STAGES.join(", ")}, or one the team added in Pipeline › Edit stages. Won and lost close the deal.`, example: "qualified" });
export const CONSENT_BASES = ["opted_in", "legitimate_interest", "customer", "none"] as const;

export const RATE_LIMIT_PER_MINUTE = 120;

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

const id = z.uuid().meta({ description: "Unique id (UUID)." });
const timestamp = z.string().meta({ format: "date-time", description: "ISO 8601 timestamp." });
const nullableText = (max: number) => z.string().trim().max(max).nullable();

export const ErrorSchema = z
  .object({
    error: z.object({
      code: z.string().meta({ description: "Stable machine-readable code, e.g. `not_found`, `validation_failed`, `rate_limited`." }),
      message: z.string().meta({ description: "What went wrong, in plain words." }),
      details: z.unknown().optional().meta({ description: "Field errors for `validation_failed`." }),
    }),
  })
  .meta({ id: "Error" });

export const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25).meta({ description: "Items per page (1-100, default 25)." }),
  cursor: z.string().max(500).optional().meta({ description: "`next_cursor` from the previous page." }),
});

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

export const Contact = z
  .object({
    id,
    company_id: id.nullable(),
    full_name: z.string().nullable(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    role: z.string().nullable(),
    kind: z.enum(["business", "consumer"]),
    consent: z.enum(CONSENT_BASES).meta({ description: "Legal basis for contacting this person." }),
    consent_source: z.string().nullable().meta({ description: "Where the consent came from (form, checkout, event...)." }),
    consent_at: timestamp.nullable(),
    email_status: z.enum(["unverified", "valid", "risky", "catch_all", "invalid"]).nullable(),
    lead_score: z.number().int().nullable(),
    suppressed: z.boolean().meta({ description: "True when the email or its domain is on the workspace's do-not-contact list." }),
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "Contact" });

export const Company = z
  .object({
    id,
    name: z.string(),
    domain: z.string().nullable(),
    website: z.string().nullable(),
    phone: z.string().nullable(),
    email: z.string().nullable(),
    address: z.string().nullable(),
    city: z.string().nullable(),
    postcode: z.string().nullable(),
    country: z.string().nullable(),
    category: z.string().nullable(),
    fit_score: z.number().int().nullable(),
    notes: z.string().nullable(),
    enriched_at: timestamp.nullable(),
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "Company" });

export const Deal = z
  .object({
    id,
    title: z.string(),
    stage: DealStage,
    value_cents: z.number().int().meta({ description: "Value in the currency's minor unit (pence, cents)." }),
    currency: z.string().meta({ description: "ISO 4217 code." }),
    contact_id: id.nullable(),
    company_id: id.nullable(),
    source: z.string().nullable(),
    created_at: timestamp,
    updated_at: timestamp,
    closed_at: timestamp.nullable(),
  })
  .meta({ id: "Deal" });

export const LeadSearch = z
  .object({
    id,
    status: z.enum(["queued", "running", "done", "failed"]),
    category: z.string().nullable(),
    place: z.string().nullable(),
    result: z.unknown().nullable().meta({ description: "When done: the businesses found (from OpenStreetMap)." }),
    error: z.string().nullable(),
    created_at: timestamp,
    finished_at: timestamp.nullable(),
  })
  .meta({ id: "LeadSearch" });

export const Fact = z
  .object({
    date: z.string().meta({ format: "date" }),
    metric: z.string(),
    dimension: z.string().meta({ description: "Breakdown value, or an empty string for the total." }),
    value: z.number(),
    source: z.string().meta({ description: "Where the number came from: `google_analytics`, `shopify`, `api`..." }),
  })
  .meta({ id: "Fact" });

export const PlanItem = z
  .object({
    id,
    key: z.string(),
    module: z.string(),
    title: z.string(),
    why: z.string(),
    steps: z.unknown(),
    effort: z.enum(["low", "medium", "high"]),
    confidence: z.enum(["low", "medium", "high"]),
    impact: z.unknown(),
    status: z.enum(["suggested", "accepted", "dismissed", "done"]),
    rank: z.number().int(),
    needs_approval: z.boolean(),
    created_at: timestamp,
  })
  .meta({ id: "PlanItem" });

export const Experiment = z
  .object({
    id,
    name: z.string(),
    hypothesis: z.string(),
    channel: z.string(),
    metric_name: z.string(),
    metric_kind: z.enum(["proportion", "mean"]),
    status: z.enum(["draft", "running", "stopped"]),
    variations: z.unknown(),
    started_at: timestamp.nullable(),
    ended_at: timestamp.nullable(),
    decision: z.enum(["ship", "keep_control", "iterate", "inconclusive"]).nullable(),
    decision_reasoning: z.string().nullable(),
    created_at: timestamp,
  })
  .meta({ id: "Experiment" });

export const Me = z
  .object({
    workspace: z.object({ id, slug: z.string() }),
    key: z.object({ id, scopes: z.array(z.enum(API_SCOPES)), rate_limit_per_minute: z.number().int() }),
  })
  .meta({ id: "Me" });

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

const consentFields = {
  consent: z.enum(CONSENT_BASES).optional().meta({ description: "Defaults to `none`. Anything else needs `consent_source`." }),
  consent_source: z.string().trim().min(1).max(200).optional(),
  consent_at: z.iso.datetime({ offset: true }).optional().meta({ description: "When consent was given. Defaults to now." }),
};

export const ContactCreate = z
  .object({
    full_name: z.string().trim().min(1).max(200).optional(),
    email: z.email().max(320).optional(),
    phone: z.string().trim().min(3).max(40).optional(),
    role: z.string().trim().max(120).optional(),
    company_id: z.uuid().optional(),
    kind: z.enum(["business", "consumer"]).optional().meta({ description: "Defaults to `business`. Consumers need `opted_in` or `customer` consent." }),
    ...consentFields,
  })
  .meta({ id: "ContactCreate" });

export const ContactUpdate = z
  .object({
    full_name: nullableText(200).optional(),
    email: z.email().max(320).nullable().optional(),
    phone: nullableText(40).optional(),
    role: nullableText(120).optional(),
    company_id: z.uuid().nullable().optional(),
    ...consentFields,
  })
  .meta({ id: "ContactUpdate" });

export const CompanyCreate = z
  .object({
    name: z.string().trim().min(1).max(200),
    domain: z.string().trim().toLowerCase().max(253).optional().meta({ description: "e.g. `smiledental.co.uk`. Must be unique in the workspace." }),
    website: z.url().max(2000).optional(),
    phone: z.string().trim().max(40).optional(),
    email: z.email().max(320).optional(),
    address: z.string().trim().max(500).optional(),
    city: z.string().trim().max(120).optional(),
    postcode: z.string().trim().max(20).optional(),
    country: z.string().trim().max(80).optional(),
    category: z.string().trim().max(120).optional(),
    notes: z.string().trim().max(5000).optional(),
  })
  .meta({ id: "CompanyCreate" });

export const DealCreate = z
  .object({
    title: z.string().trim().min(1).max(200),
    stage: DealStage.optional(),
    value_cents: z.number().int().min(0).max(1e13).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/).optional().meta({ description: "ISO 4217 code. Defaults to GBP." }),
    contact_id: z.uuid().optional(),
    company_id: z.uuid().optional(),
    source: z.string().trim().max(120).optional(),
  })
  .meta({ id: "DealCreate" });

export const DealStageMove = z.object({ stage: DealStage }).meta({ id: "DealStageMove" });

export const LeadSearchCreate = z
  .object({
    category: z.string().trim().min(2).max(100).meta({ description: "What kind of business, e.g. `dentist`." }),
    place: z.string().trim().min(2).max(200).meta({ description: "Where, e.g. `Leeds, UK`." }),
  })
  .meta({ id: "LeadSearchCreate" });

export const FactsWrite = z
  .object({
    facts: z
      .array(
        z.object({
          date: z.iso.date(),
          metric: z.string().regex(/^[a-z_]{2,40}$/).meta({ description: "Lowercase letters and underscores, e.g. `revenue` or `bookings`." }),
          dimension: z.string().max(200).optional(),
          value: z.number().finite(),
        }),
      )
      .min(1)
      .max(1000),
  })
  .meta({ id: "FactsWrite" });

// ---------------------------------------------------------------------------
// Query strings
// ---------------------------------------------------------------------------

export const ContactListQuery = ListQuery.extend({
  q: z.string().trim().max(100).optional().meta({ description: "Matches name or email." }),
  email: z.string().trim().max(320).optional().meta({ description: "Exact email (case-insensitive)." }),
  company_id: z.uuid().optional(),
});
export const CompanyListQuery = ListQuery.extend({
  q: z.string().trim().max(100).optional().meta({ description: "Matches name." }),
  domain: z.string().trim().toLowerCase().max(253).optional(),
});
export const DealListQuery = ListQuery.extend({
  stage: DealStage.optional(),
  contact_id: z.uuid().optional(),
  company_id: z.uuid().optional(),
});
export const FactsQuery = z.object({
  metric: z.string().regex(/^[a-z_]{2,40}$/).optional(),
  source: z.string().max(40).optional(),
  from: z.iso.date().optional().meta({ description: "First day (inclusive). Defaults to 30 days ago." }),
  to: z.iso.date().optional().meta({ description: "Last day (inclusive). Defaults to today." }),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
  cursor: z.string().max(500).optional(),
});
export const PlanItemsQuery = ListQuery.extend({
  status: z.enum(["suggested", "accepted", "dismissed", "done"]).optional(),
  module: z.string().max(60).optional(),
});
export const ExperimentsQuery = ListQuery.extend({
  status: z.enum(["draft", "running", "stopped"]).optional(),
});

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

type Schema = z.ZodType;
type Op = {
  method: "get" | "post" | "patch";
  path: string;
  operationId: string;
  tag: string;
  summary: string;
  description?: string;
  scope: Scope;
  query?: z.ZodObject;
  pathParams?: string[];
  body?: Schema;
  /** A resource schema; `list: true` wraps it in a page. */
  response: { schema: Schema; list?: boolean; status?: 200 | 201 | 202 };
};

export const OPERATIONS: Op[] = [
  { method: "get", path: "/me", operationId: "getMe", tag: "Workspace", summary: "Check your key", description: "Returns the workspace and scopes of the key you used.", scope: "read", response: { schema: Me } },
  { method: "get", path: "/contacts", operationId: "listContacts", tag: "Contacts", summary: "List contacts", description: "Newest first.", scope: "read", query: ContactListQuery, response: { schema: Contact, list: true } },
  {
    method: "post", path: "/contacts", operationId: "createContact", tag: "Contacts", summary: "Add a contact",
    description: "Needs a name, email or phone. Emails on the do-not-contact list are refused (`suppressed`). Consent other than `none` needs `consent_source`; consumers need `opted_in` or `customer` consent. Fires the `contact.created` webhook.",
    scope: "write:contacts", body: ContactCreate, response: { schema: Contact, status: 201 },
  },
  { method: "get", path: "/contacts/{id}", operationId: "getContact", tag: "Contacts", summary: "Get a contact", scope: "read", pathParams: ["id"], response: { schema: Contact } },
  { method: "patch", path: "/contacts/{id}", operationId: "updateContact", tag: "Contacts", summary: "Update a contact", description: "Only the fields you send change. The same consent and do-not-contact rules apply.", scope: "write:contacts", pathParams: ["id"], body: ContactUpdate, response: { schema: Contact } },
  { method: "get", path: "/companies", operationId: "listCompanies", tag: "Companies", summary: "List companies", description: "Newest first.", scope: "read", query: CompanyListQuery, response: { schema: Company, list: true } },
  { method: "post", path: "/companies", operationId: "createCompany", tag: "Companies", summary: "Add a company", description: "A domain already in the workspace is refused (`conflict`).", scope: "write:companies", body: CompanyCreate, response: { schema: Company, status: 201 } },
  { method: "get", path: "/companies/{id}", operationId: "getCompany", tag: "Companies", summary: "Get a company", scope: "read", pathParams: ["id"], response: { schema: Company } },
  { method: "get", path: "/deals", operationId: "listDeals", tag: "Deals", summary: "List deals", description: "Newest first.", scope: "read", query: DealListQuery, response: { schema: Deal, list: true } },
  { method: "post", path: "/deals", operationId: "createDeal", tag: "Deals", summary: "Add a deal", scope: "write:deals", body: DealCreate, response: { schema: Deal, status: 201 } },
  { method: "post", path: "/deals/{id}/stage", operationId: "moveDealStage", tag: "Deals", summary: "Move a deal to another stage", description: "Records the move on the timeline, sets `closed_at` for won and lost, and fires the `deal.stage_changed` webhook.", scope: "write:deals", pathParams: ["id"], body: DealStageMove, response: { schema: Deal } },
  { method: "post", path: "/leads/search", operationId: "startLeadSearch", tag: "Leads", summary: "Start a lead search", description: "Finds local businesses from OpenStreetMap in the background. Poll the returned search until `status` is `done`. Up to 200 background jobs an hour per workspace.", scope: "write:leads", body: LeadSearchCreate, response: { schema: LeadSearch, status: 202 } },
  { method: "get", path: "/leads/search/{id}", operationId: "getLeadSearch", tag: "Leads", summary: "Get a lead search", scope: "read", pathParams: ["id"], response: { schema: LeadSearch } },
  { method: "get", path: "/facts", operationId: "listFacts", tag: "Metrics", summary: "Read daily metrics", description: "Daily numbers from every connected source, oldest first.", scope: "read", query: FactsQuery, response: { schema: Fact, list: true } },
  { method: "post", path: "/facts", operationId: "writeFacts", tag: "Metrics", summary: "Write daily metrics", description: "Saves up to 1,000 daily numbers with source `api`. A number for the same day, metric and dimension replaces the old one.", scope: "write:facts", body: FactsWrite, response: { schema: z.object({ written: z.number().int() }) } },
  { method: "get", path: "/plan-items", operationId: "listPlanItems", tag: "Growth plan", summary: "List growth plan items", description: "Highest-ranked first.", scope: "read", query: PlanItemsQuery, response: { schema: PlanItem, list: true } },
  { method: "get", path: "/experiments", operationId: "listExperiments", tag: "Experiments", summary: "List experiments", description: "Newest first.", scope: "read", query: ExperimentsQuery, response: { schema: Experiment, list: true } },
  { method: "get", path: "/experiments/{id}", operationId: "getExperiment", tag: "Experiments", summary: "Get an experiment", scope: "read", pathParams: ["id"], response: { schema: Experiment } },
];

// ---------------------------------------------------------------------------
// OpenAPI 3.1
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

// Named schemas (meta id) come out of zod as { $ref: "#/$defs/Name", $defs };
// this unwraps them and moves any other $defs into components.schemas.
function jsonSchema(schema: Schema, io: "input" | "output", sink?: Json): Json {
  const raw = z.toJSONSchema(schema, { target: "draft-2020-12", io, unrepresentable: "any", reused: "inline" }) as Json;
  delete raw.$schema;
  const defs = (raw.$defs ?? {}) as Record<string, Json>;
  delete raw.$defs;
  let out = raw;
  const self = typeof raw.$ref === "string" ? raw.$ref.replace("#/$defs/", "") : null;
  if (self && defs[self] && Object.keys(raw).length === 1) {
    out = defs[self]!;
    delete defs[self];
  }
  const rewrite = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(rewrite);
    if (v && typeof v === "object") {
      const o: Json = {};
      for (const [k, x] of Object.entries(v)) {
        if (k === "id" && typeof x === "string") continue;
        o[k] = k === "$ref" && typeof x === "string" ? x.replace("#/$defs/", "#/components/schemas/") : rewrite(x);
      }
      return o;
    }
    return v;
  };
  for (const [name, def] of Object.entries(defs)) if (sink && !sink[name]) sink[name] = rewrite(def);
  return rewrite(out) as Json;
}

function componentName(schema: Schema): string | null {
  const meta = z.globalRegistry.get(schema) as { id?: string } | undefined;
  return meta?.id ?? null;
}

const errorResponses = (op: Op): Json => {
  const ref = { $ref: "#/components/responses/Error" };
  const out: Json = { "401": ref, "403": ref, "429": ref };
  if (op.body || op.query) out["422"] = ref;
  if (op.pathParams) out["404"] = ref;
  if (op.method !== "get") out["409"] = ref;
  return out;
};

const WEBHOOK_DOC = `Webhooks are signed the Standard Webhooks (Svix) way. Each request carries \`webhook-id\`, \`webhook-timestamp\` and \`webhook-signature\` headers (and the same values as \`svix-*\`). The signature is \`v1,\` + base64 HMAC-SHA256 of \`<id>.<timestamp>.<raw body>\`, keyed with the base64-decoded part of your endpoint's \`whsec_\` secret. Verify it with any Svix or Standard Webhooks library and reject timestamps more than five minutes old. Failed deliveries are retried after 5 seconds, 5 minutes, 30 minutes, 2, 5, 10 and 10 hours. The \`webhook-id\` stays the same across retries, so you can ignore duplicates.`;

export function buildOpenApi(serverUrl: string): Json {
  const schemas: Json = { Error: jsonSchema(ErrorSchema, "output") };
  const register = (schema: Schema, io: "input" | "output"): Json => {
    const name = componentName(schema);
    if (!name) return jsonSchema(schema, io, schemas);
    if (!schemas[name]) schemas[name] = jsonSchema(schema, io, schemas);
    return { $ref: `#/components/schemas/${name}` };
  };

  const paths: Record<string, Json> = {};
  for (const op of OPERATIONS) {
    const parameters: Json[] = [];
    for (const p of op.pathParams ?? []) parameters.push({ name: p, in: "path", required: true, schema: { type: "string", format: "uuid" } });
    if (op.query) {
      for (const [name, field] of Object.entries(op.query.shape)) {
        const s = jsonSchema(field as Schema, "input");
        const description = s.description;
        delete s.description;
        parameters.push({ name, in: "query", required: false, schema: s, ...(description ? { description } : {}) });
      }
    }
    const item = register(op.response.schema, "output");
    const body = op.response.list
      ? { type: "object", required: ["data", "next_cursor"], properties: { data: { type: "array", items: item }, next_cursor: { type: ["string", "null"], description: "Pass as `cursor` to get the next page; null on the last page." } } }
      : item;
    const status = String(op.response.status ?? 200);
    paths[op.path] ??= {};
    paths[op.path]![op.method] = {
      operationId: op.operationId,
      tags: [op.tag],
      summary: op.summary,
      description: [op.description, `Scope: \`${op.scope}\`.`].filter(Boolean).join("\n\n"),
      security: [{ apiKey: [] }],
      ...(parameters.length ? { parameters } : {}),
      ...(op.body ? { requestBody: { required: true, content: { "application/json": { schema: register(op.body, "input") } } } } : {}),
      responses: { [status]: { description: "OK", content: { "application/json": { schema: body } } }, ...errorResponses(op) },
    };
  }

  const webhookPayload = (event: WebhookEvent, data: Schema): Json => ({
    post: {
      summary: WEBHOOK_EVENT_LABELS[event],
      description: WEBHOOK_DOC,
      requestBody: {
        content: {
          "application/json": {
            schema: { type: "object", required: ["type", "timestamp", "data"], properties: { type: { const: event }, timestamp: { type: "string", format: "date-time" }, data: jsonSchema(data, "output") } },
          },
        },
      },
      responses: { "2XX": { description: "Return any 2xx status to acknowledge the event." } },
    },
  });

  return {
    openapi: "3.1.0",
    info: {
      title: "climbOS API",
      version: API_VERSION,
      description: [
        "The climbOS REST API reads and writes one workspace's growth data: contacts, companies, deals, daily metrics, the growth plan and experiments.",
        "Ask climbOS support for a key for your workspace and send it as `Authorization: Bearer cos_...`. Each key belongs to one workspace and carries scopes.",
        `Each key may make ${RATE_LIMIT_PER_MINUTE} requests a minute; responses carry \`RateLimit-Limit\`, \`RateLimit-Remaining\` and \`RateLimit-Reset\` headers, and a 429 comes with \`Retry-After\`.`,
        "Lists return `{ data, next_cursor }`; pass `next_cursor` back as `cursor` for the next page. Errors are `{ error: { code, message } }`.",
        "The same key also works with the climbOS MCP server at `/api/mcp` (Streamable HTTP), so Claude and other AI assistants can use your data.",
      ].join("\n\n"),
      license: { name: "AGPL-3.0-or-later", identifier: "AGPL-3.0-or-later" },
    },
    servers: [{ url: serverUrl }],
    tags: ["Workspace", "Contacts", "Companies", "Deals", "Leads", "Metrics", "Growth plan", "Experiments"].map((name) => ({ name })),
    security: [{ apiKey: [] }],
    paths,
    webhooks: {
      "contact.created": webhookPayload("contact.created", Contact.omit({ suppressed: true, consent_at: true, email_status: true, lead_score: true, updated_at: true }).extend({ source: z.string().nullable() })),
      "deal.stage_changed": webhookPayload(
        "deal.stage_changed",
        z.object({ id, title: z.string(), from: DealStage, to: DealStage, value_cents: z.number().int(), currency: z.string(), contact_id: id.nullable(), company_id: id.nullable(), closed_at: timestamp.nullable(), changed_at: timestamp }),
      ),
      // Outreach (supabase/migrations/20261130270000_outreach_sending.sql). Business contact details only.
      "outreach.email_sent": webhookPayload(
        "outreach.email_sent",
        z.object({ message_id: id, campaign_id: id.nullable(), contact_id: id.nullable(), to: z.string(), from: z.string(), kind: z.enum(["campaign", "subsequence", "reply"]), step: z.number().int().nullable(), variant: z.string().nullable(), sent_at: timestamp }),
      ),
      "outreach.reply_received": webhookPayload(
        "outreach.reply_received",
        z.object({ message_id: id, thread_id: id, campaign_id: id.nullable(), contact_id: id.nullable(), from: z.string(), subject: z.string().nullable(), received_at: timestamp }),
      ),
      "outreach.lead_interested": webhookPayload(
        "outreach.lead_interested",
        z.object({ thread_id: id, campaign_id: id.nullable(), contact_id: id.nullable(), email: z.string().nullable(), labelled_by: z.enum(["person", "climbos"]) }),
      ),
      "outreach.bounced": webhookPayload("outreach.bounced", z.object({ campaign_id: id, contact_id: id, email: z.string(), outcome: z.string().nullable() })),
      "outreach.unsubscribed": webhookPayload("outreach.unsubscribed", z.object({ campaign_id: id, contact_id: id, email: z.string() })),
      // More events (supabase/migrations/20261227200400_more_webhooks.sql).
      "outreach.person_added": webhookPayload("outreach.person_added", z.object({ campaign_id: id, contact_id: id, email: z.string(), waiting_for_approval: z.boolean() })),
      "outreach.reply_labelled": webhookPayload(
        "outreach.reply_labelled",
        z.object({ thread_id: id, campaign_id: id.nullable(), contact_id: id.nullable(), email: z.string().nullable(), label: z.string(), previous_label: z.string().nullable(), labelled_by: z.enum(["person", "climbos"]) }),
      ),
      "outreach.meeting_booked": webhookPayload(
        "outreach.meeting_booked",
        z.object({ thread_id: id, campaign_id: id.nullable(), contact_id: id.nullable(), email: z.string().nullable(), labelled_by: z.enum(["person", "climbos"]) }),
      ),
      "outreach.campaign_started": webhookPayload("outreach.campaign_started", z.object({ campaign_id: id, name: z.string(), people: z.number().int(), approved_at: timestamp })),
      "outreach.campaign_finished": webhookPayload("outreach.campaign_finished", z.object({ campaign_id: id, name: z.string(), people: z.number().int(), replied: z.number().int() })),
      "task.completed": webhookPayload(
        "task.completed",
        z.object({ task_id: id, title: z.string(), contact_id: id.nullable(), company_id: id.nullable(), deal_id: id.nullable(), assignee: id.nullable(), done_by: id.nullable(), done_at: timestamp, source: z.string() }),
      ),
      "lead.status_changed": webhookPayload(
        "lead.status_changed",
        z.object({ kind: z.enum(["person", "company"]), contact_id: id.optional(), company_id: id.optional(), status: z.string().nullable(), previous_status: z.string().nullable() }),
      ),
    },
    components: {
      securitySchemes: { apiKey: { type: "http", scheme: "bearer", bearerFormat: "cos_<64 hex characters>", description: "A workspace API key, issued by climbOS support." } },
      responses: { Error: { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } },
      schemas,
    },
  };
}
