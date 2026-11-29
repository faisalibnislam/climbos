import "server-only";
import type { z } from "zod";
import type { ApiContext } from "./auth";
import { decodeKeyset, decodeOffset, encodeKeyset, encodeOffset, exactIlike, keysetFilter, searchTerm } from "./cursor";
import { ApiError, fromDatabase, notFound } from "./errors";
import type {
  CompanyCreate,
  CompanyListQuery,
  ContactCreate,
  ContactListQuery,
  ContactUpdate,
  DealCreate,
  DealListQuery,
  ExperimentsQuery,
  FactsQuery,
  FactsWrite,
  LeadSearchCreate,
  PlanItemsQuery,
} from "./spec";

// What the public API and the MCP server can do, for one workspace. Every
// query here runs with the service-role client, so each one filters by
// ctx.workspaceId (from the API key) and every insert sets it explicitly.
// Input objects come from the spec's schemas, which drop unknown fields,
// so a workspace_id in a request body never reaches the database.

type Page<T> = { data: T[]; next_cursor: string | null };
type Ctx = Pick<ApiContext, "db" | "workspaceId" | "keyId">;

const CONTACT_COLUMNS =
  "id, company_id, full_name, email, phone, role, kind, consent, consent_source, consent_at, email_status, lead_score, created_at, updated_at";
const COMPANY_COLUMNS =
  "id, name, domain, website, phone, email, address, city, postcode, country, category, fit_score, notes, enriched_at, created_at, updated_at";
const DEAL_COLUMNS = "id, title, stage, value_cents, currency, contact_id, company_id, source, created_at, updated_at, closed_at";
const PLAN_COLUMNS = "id, key, module, title, why, steps, effort, confidence, impact, status, rank, needs_approval, created_at";
const EXPERIMENT_COLUMNS =
  "id, name, hypothesis, channel, metric_name, metric_kind, status, variations, started_at, ended_at, decision, decision_reasoning, created_at";

type Row = Record<string, unknown> & { id: string; created_at: string };

function badCursor(): never {
  throw new ApiError(422, "validation_failed", "That cursor isn't valid. Start again without it.");
}

/** Applies a keyset cursor and limit to a created_at desc, id desc query, then builds the page. */
async function keysetPage<T extends Row>(
  query: { or: (f: string) => unknown; order: (c: string, o: { ascending: boolean }) => unknown; limit: (n: number) => unknown },
  cursor: string | undefined,
  limit: number,
): Promise<Page<T>> {
  let q = query as unknown as {
    or: (f: string) => typeof q;
    order: (c: string, o: { ascending: boolean }) => typeof q;
    limit: (n: number) => PromiseLike<{ data: T[] | null; error: { code?: string; message?: string } | null }>;
  };
  if (cursor) {
    const c = decodeKeyset(cursor);
    if (!c) badCursor();
    q = q.or(keysetFilter(c));
  }
  const { data, error } = await q.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(limit + 1);
  if (error) throw fromDatabase(error);
  const rows = data ?? [];
  const more = rows.length > limit;
  const page = more ? rows.slice(0, limit) : rows;
  return { data: page, next_cursor: more ? encodeKeyset(page[page.length - 1]!) : null };
}

// ---------------------------------------------------------------------------
// Do-not-contact list
// ---------------------------------------------------------------------------

const domainOf = (email: string) => email.split("@")[1]?.toLowerCase() ?? "";

/** The subset of these emails that are suppressed (by address or by domain). */
export async function suppressedEmails(ctx: Ctx, emails: (string | null)[]): Promise<Set<string>> {
  const list = [...new Set(emails.filter((e): e is string => !!e).map((e) => e.toLowerCase()))];
  if (list.length === 0) return new Set();
  const values = [...new Set([...list, ...list.map(domainOf)])].filter(Boolean);
  const { data, error } = await ctx.db.from("suppressions").select("value").eq("workspace_id", ctx.workspaceId).in("value", values);
  if (error) throw fromDatabase(error);
  const blocked = new Set((data ?? []).map((r) => r.value as string));
  return new Set(list.filter((e) => blocked.has(e) || blocked.has(domainOf(e))));
}

async function withSuppressed<T extends Record<string, unknown>>(ctx: Ctx, rows: T[]): Promise<(T & { suppressed: boolean })[]> {
  const hits = await suppressedEmails(ctx, rows.map((r) => (typeof r.email === "string" ? r.email : null)));
  return rows.map((r) => ({ ...r, suppressed: typeof r.email === "string" && hits.has(r.email.toLowerCase()) }));
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

export async function listContacts(ctx: Ctx, q: z.output<typeof ContactListQuery>) {
  let query = ctx.db.from("contacts").select(CONTACT_COLUMNS).eq("workspace_id", ctx.workspaceId);
  if (q.email) {
    // Exact match, ignoring case: wildcards in the filter must not widen it.
    const pattern = exactIlike(q.email);
    query = pattern === null ? query.eq("email", q.email.toLowerCase()) : query.ilike("email", pattern);
  }
  if (q.company_id) query = query.eq("company_id", q.company_id);
  const term = searchTerm(q.q);
  if (term) query = query.or(`full_name.ilike."*${term}*",email.ilike."*${term}*"`);
  const page = await keysetPage<Row>(query, q.cursor, q.limit);
  return { ...page, data: await withSuppressed(ctx, page.data) };
}

export async function getContact(ctx: Ctx, id: string) {
  const { data, error } = await ctx.db.from("contacts").select(CONTACT_COLUMNS).eq("workspace_id", ctx.workspaceId).eq("id", id).maybeSingle();
  if (error) throw fromDatabase(error);
  if (!data) throw notFound("That contact");
  return (await withSuppressed(ctx, [data as Row]))[0]!;
}

type ConsentState = { kind: string; consent: string; consent_source: string | null };

function checkConsent(c: ConsentState) {
  if (c.consent !== "none" && !c.consent_source) {
    throw new ApiError(422, "validation_failed", "Say where consent came from (consent_source) when consent isn't \"none\".");
  }
  if (c.kind === "consumer" && c.consent !== "opted_in" && c.consent !== "customer") {
    throw new ApiError(422, "validation_failed", "Consumers can only be added with \"opted_in\" or \"customer\" consent.");
  }
}

async function refuseSuppressed(ctx: Ctx, email: string | null | undefined) {
  if (email && (await suppressedEmails(ctx, [email])).size > 0) {
    throw new ApiError(409, "suppressed", "That email address (or its domain) is on this workspace's do-not-contact list.");
  }
}

export async function createContact(ctx: Ctx, input: z.output<typeof ContactCreate>) {
  if (!input.full_name && !input.email && !input.phone) {
    throw new ApiError(422, "validation_failed", "Give at least a name, an email or a phone number.");
  }
  const consent = input.consent ?? "none";
  const kind = input.kind ?? "business";
  checkConsent({ kind, consent, consent_source: input.consent_source ?? null });
  await refuseSuppressed(ctx, input.email);
  const { data, error } = await ctx.db
    .from("contacts")
    .insert({
      workspace_id: ctx.workspaceId,
      full_name: input.full_name ?? null,
      email: input.email?.toLowerCase() ?? null,
      phone: input.phone ?? null,
      role: input.role ?? null,
      company_id: input.company_id ?? null,
      kind,
      consent,
      consent_source: consent === "none" ? null : (input.consent_source ?? null),
      consent_at: consent === "none" ? null : (input.consent_at ?? new Date().toISOString()),
      source: { kind: "api", key_id: ctx.keyId },
    })
    .select(CONTACT_COLUMNS)
    .single();
  if (error) throw fromDatabase(error);
  return { ...(data as Row), suppressed: false };
}

export async function updateContact(ctx: Ctx, id: string, input: z.output<typeof ContactUpdate>) {
  const current = await getContact(ctx, id);
  const patch: Record<string, unknown> = {};
  for (const k of ["full_name", "phone", "role", "company_id"] as const) {
    if (input[k] !== undefined) patch[k] = input[k];
  }
  if (input.email !== undefined) patch.email = input.email?.toLowerCase() ?? null;
  if (input.consent !== undefined) patch.consent = input.consent;
  if (input.consent_source !== undefined) patch.consent_source = input.consent_source;

  const next: ConsentState = {
    kind: current.kind as string,
    consent: (patch.consent ?? current.consent) as string,
    consent_source: (patch.consent_source ?? current.consent_source ?? null) as string | null,
  };
  checkConsent(next);
  if (input.consent !== undefined && input.consent !== current.consent) {
    patch.consent_at = input.consent === "none" ? null : (input.consent_at ?? new Date().toISOString());
    if (input.consent === "none") patch.consent_source = null;
  } else if (input.consent_at !== undefined) {
    patch.consent_at = input.consent_at;
  }
  const email = (patch.email !== undefined ? patch.email : current.email) as string | null;
  if (patch.email !== undefined || (next.consent !== "none" && next.consent !== current.consent)) await refuseSuppressed(ctx, email);
  if (Object.keys(patch).length === 0) return current;

  patch.updated_at = new Date().toISOString();
  const { data, error } = await ctx.db
    .from("contacts")
    .update(patch)
    .eq("workspace_id", ctx.workspaceId)
    .eq("id", id)
    .select(CONTACT_COLUMNS)
    .single();
  if (error) throw fromDatabase(error);
  return (await withSuppressed(ctx, [data as Row]))[0]!;
}

// ---------------------------------------------------------------------------
// Companies
// ---------------------------------------------------------------------------

export async function listCompanies(ctx: Ctx, q: z.output<typeof CompanyListQuery>) {
  let query = ctx.db.from("companies").select(COMPANY_COLUMNS).eq("workspace_id", ctx.workspaceId);
  if (q.domain) query = query.eq("domain", q.domain.replace(/^www\./, ""));
  const term = searchTerm(q.q);
  if (term) query = query.or(`name.ilike."*${term}*",domain.ilike."*${term}*"`);
  return keysetPage<Row>(query, q.cursor, q.limit);
}

export async function getCompany(ctx: Ctx, id: string) {
  const { data, error } = await ctx.db.from("companies").select(COMPANY_COLUMNS).eq("workspace_id", ctx.workspaceId).eq("id", id).maybeSingle();
  if (error) throw fromDatabase(error);
  if (!data) throw notFound("That company");
  return data as Row;
}

export async function createCompany(ctx: Ctx, input: z.output<typeof CompanyCreate>) {
  const domain = input.domain ? input.domain.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "") : null;
  if (domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw new ApiError(422, "validation_failed", "That domain doesn't look right.");
  const { data, error } = await ctx.db
    .from("companies")
    .insert({
      workspace_id: ctx.workspaceId,
      name: input.name,
      domain,
      website: input.website ?? null,
      phone: input.phone ?? null,
      email: input.email?.toLowerCase() ?? null,
      address: input.address ?? null,
      city: input.city ?? null,
      postcode: input.postcode ?? null,
      country: input.country ?? null,
      category: input.category ?? null,
      notes: input.notes ?? null,
      source: { kind: "api", key_id: ctx.keyId },
    })
    .select(COMPANY_COLUMNS)
    .single();
  if (error) throw fromDatabase(error);
  return data as Row;
}

// ---------------------------------------------------------------------------
// Deals
// ---------------------------------------------------------------------------

export async function listDeals(ctx: Ctx, q: z.output<typeof DealListQuery>) {
  let query = ctx.db.from("deals").select(DEAL_COLUMNS).eq("workspace_id", ctx.workspaceId);
  if (q.stage) query = query.eq("stage", q.stage);
  if (q.contact_id) query = query.eq("contact_id", q.contact_id);
  if (q.company_id) query = query.eq("company_id", q.company_id);
  return keysetPage<Row>(query, q.cursor, q.limit);
}

export async function createDeal(ctx: Ctx, input: z.output<typeof DealCreate>) {
  const { data, error } = await ctx.db
    .from("deals")
    .insert({
      workspace_id: ctx.workspaceId,
      title: input.title,
      stage: input.stage ?? "lead",
      value_cents: input.value_cents ?? 0,
      ...(input.currency ? { currency: input.currency } : {}),
      contact_id: input.contact_id ?? null,
      company_id: input.company_id ?? null,
      source: input.source ?? "api",
    })
    .select(DEAL_COLUMNS)
    .single();
  if (error) throw fromDatabase(error);
  return data as Row;
}

export async function moveDeal(ctx: Ctx, id: string, stage: string) {
  const { data, error } = await ctx.db
    .from("deals")
    .update({ stage })
    .eq("workspace_id", ctx.workspaceId)
    .eq("id", id)
    .select(DEAL_COLUMNS)
    .maybeSingle();
  if (error) throw fromDatabase(error);
  if (!data) throw notFound("That deal");
  return data as Row;
}

// ---------------------------------------------------------------------------
// Lead searches (background jobs)
// ---------------------------------------------------------------------------

type JobRow = { id: string; status: string; payload: { category?: string; place?: string }; result: unknown; error: string | null; created_at: string; finished_at: string | null };

const leadSearchOut = (r: JobRow) => ({
  id: r.id,
  status: r.status,
  category: r.payload?.category ?? null,
  place: r.payload?.place ?? null,
  result: r.result ?? null,
  error: r.error,
  created_at: r.created_at,
  finished_at: r.finished_at,
});

export async function getLeadSearch(ctx: Ctx, id: string) {
  const { data, error } = await ctx.db
    .from("job_requests")
    .select("id, status, payload, result, error, created_at, finished_at")
    .eq("workspace_id", ctx.workspaceId)
    .eq("kind", "lead_search")
    .eq("id", id)
    .maybeSingle();
  if (error) throw fromDatabase(error);
  if (!data) throw notFound("That lead search");
  return leadSearchOut(data as JobRow);
}

export async function startLeadSearch(ctx: Ctx, input: z.output<typeof LeadSearchCreate>) {
  const { data, error } = await ctx.db.rpc("api_enqueue_job", {
    ws: ctx.workspaceId,
    kind: "lead_search",
    payload: { category: input.category, place: input.place },
  });
  if (error) throw fromDatabase(error);
  return getLeadSearch(ctx, data as string);
}

// ---------------------------------------------------------------------------
// Daily facts
// ---------------------------------------------------------------------------

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export async function listFacts(ctx: Ctx, q: z.output<typeof FactsQuery>) {
  const to = q.to ?? isoDay(new Date());
  const from = q.from ?? isoDay(new Date(Date.now() - 30 * 86_400_000));
  if (from > to) throw new ApiError(422, "validation_failed", "\"from\" must be on or before \"to\".");
  const offset = q.cursor ? (decodeOffset(q.cursor) ?? badCursor()).o : 0;
  let query = ctx.db
    .from("daily_facts")
    .select("date, metric, dimension, value, source")
    .eq("workspace_id", ctx.workspaceId)
    .gte("date", from)
    .lte("date", to);
  if (q.metric) query = query.eq("metric", q.metric);
  if (q.source) query = query.eq("source", q.source);
  const { data, error } = await query
    .order("date")
    .order("metric")
    .order("dimension")
    .order("source")
    .range(offset, offset + q.limit);
  if (error) throw fromDatabase(error);
  const rows = (data ?? []).map((r) => ({ ...r, value: Number(r.value) }));
  const more = rows.length > q.limit;
  return { data: more ? rows.slice(0, q.limit) : rows, next_cursor: more ? encodeOffset(offset + q.limit) : null };
}

export async function writeFacts(ctx: Ctx, input: z.output<typeof FactsWrite>) {
  const now = new Date().toISOString();
  // Last value wins for duplicates within one request.
  const byKey = new Map<string, Record<string, unknown>>();
  for (const f of input.facts) {
    const dimension = f.dimension ?? "";
    byKey.set(`${f.date}|${f.metric}|${dimension}`, {
      workspace_id: ctx.workspaceId,
      date: f.date,
      metric: f.metric,
      dimension,
      value: f.value,
      source: "api",
      updated_at: now,
    });
  }
  const { error } = await ctx.db.from("daily_facts").upsert([...byKey.values()], { onConflict: "workspace_id,metric,date,dimension,source" });
  if (error) throw fromDatabase(error);
  return { written: byKey.size };
}

/** Totals per metric over a range, for the MCP server's get_metrics. */
export function summariseFacts(rows: { metric: string; dimension: string; value: number; date: string }[]) {
  const out = new Map<string, { metric: string; total: number; days: number; first_day: string; last_day: string }>();
  for (const r of rows) {
    if (r.dimension !== "") continue;
    const m = out.get(r.metric) ?? { metric: r.metric, total: 0, days: 0, first_day: r.date, last_day: r.date };
    m.total += r.value;
    m.days += 1;
    if (r.date < m.first_day) m.first_day = r.date;
    if (r.date > m.last_day) m.last_day = r.date;
    out.set(r.metric, m);
  }
  return [...out.values()].sort((a, b) => a.metric.localeCompare(b.metric));
}

// ---------------------------------------------------------------------------
// Growth plan and experiments (read only)
// ---------------------------------------------------------------------------

export async function listPlanItems(ctx: Ctx, q: z.output<typeof PlanItemsQuery>) {
  const offset = q.cursor ? (decodeOffset(q.cursor) ?? badCursor()).o : 0;
  let query = ctx.db.from("plan_items").select(PLAN_COLUMNS).eq("workspace_id", ctx.workspaceId);
  if (q.status) query = query.eq("status", q.status);
  if (q.module) query = query.eq("module", q.module);
  const { data, error } = await query.order("rank").order("id").range(offset, offset + q.limit);
  if (error) throw fromDatabase(error);
  const rows = data ?? [];
  const more = rows.length > q.limit;
  return { data: more ? rows.slice(0, q.limit) : rows, next_cursor: more ? encodeOffset(offset + q.limit) : null };
}

export async function listExperiments(ctx: Ctx, q: z.output<typeof ExperimentsQuery>) {
  let query = ctx.db.from("experiments").select(EXPERIMENT_COLUMNS).eq("workspace_id", ctx.workspaceId);
  if (q.status) query = query.eq("status", q.status);
  return keysetPage<Row>(query, q.cursor, q.limit);
}

export async function getExperiment(ctx: Ctx, id: string) {
  const { data, error } = await ctx.db.from("experiments").select(EXPERIMENT_COLUMNS).eq("workspace_id", ctx.workspaceId).eq("id", id).maybeSingle();
  if (error) throw fromDatabase(error);
  if (!data) throw notFound("That experiment");
  return data as Row;
}
