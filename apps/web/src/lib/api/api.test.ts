import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeKeyset, decodeOffset, encodeKeyset, encodeOffset, exactIlike, keysetFilter, searchTerm } from "./cursor";
import { fromDatabase } from "./errors";
import { API_SCOPES, buildOpenApi, ContactCreate, OPERATIONS, WEBHOOK_EVENTS } from "./spec";

// The events were last extended in the outreach engine's sending migration.
const migration = ["20261129190000_api.sql", "20261130270000_outreach_sending.sql", "20261227200400_more_webhooks.sql"].map((f) => readFileSync(join(__dirname, "../../../../../supabase/migrations", f), "utf8")).join("\n");

describe("OpenAPI document", () => {
  const doc = buildOpenApi("https://climbos.app/api/v1") as {
    openapi: string;
    paths: Record<string, Record<string, { operationId: string; responses: Record<string, unknown>; requestBody?: unknown }>>;
    components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
    webhooks: Record<string, unknown>;
  };

  it("is OpenAPI 3.1 with every operation and its schemas", () => {
    expect(doc.openapi).toBe("3.1.0");
    const ids = Object.values(doc.paths).flatMap((p) => Object.values(p).map((o) => o.operationId));
    expect(ids.sort()).toEqual(OPERATIONS.map((o) => o.operationId).sort());
    expect(doc.paths["/contacts"]!.post!.requestBody).toBeDefined();
    expect(doc.paths["/contacts"]!.get!.responses["200"]).toBeDefined();
    expect(Object.keys(doc.components.schemas)).toEqual(expect.arrayContaining(["Error", "Contact", "ContactCreate", "Company", "Deal", "Fact", "PlanItem", "Experiment"]));
    expect(doc.components.schemas.Contact!.properties).toHaveProperty("suppressed");
    expect(Object.keys(doc.webhooks).sort()).toEqual([...WEBHOOK_EVENTS].sort());
    expect(JSON.stringify(doc)).not.toMatch(/workspace_id/);
  });

  it("drops unknown fields such as workspace_id from bodies", () => {
    const parsed = ContactCreate.parse({ full_name: "Ana", workspace_id: "00000000-0000-4000-8000-000000000000" });
    expect(parsed).toEqual({ full_name: "Ana" });
  });

  it("lists the same scopes and events as the database", () => {
    for (const s of API_SCOPES) expect(migration).toContain(`'${s}'`);
    for (const e of WEBHOOK_EVENTS) expect(migration).toContain(`'${e}'`);
  });
});

describe("cursors", () => {
  it("round-trips and rejects anything that could change a filter", () => {
    const row = { created_at: "2026-11-29T10:00:00.123456+00:00", id: "0b1c2d3e-0000-4000-8000-000000000000" };
    const c = decodeKeyset(encodeKeyset(row));
    expect(c).toEqual({ c: row.created_at, i: row.id });
    expect(keysetFilter(c!)).toBe(`created_at.lt."${row.created_at}",and(created_at.eq."${row.created_at}",id.lt.${row.id})`);
    const evil = Buffer.from(JSON.stringify({ c: "2026-01-01),id.gt.(0", i: row.id })).toString("base64url");
    expect(decodeKeyset(evil)).toBeNull();
    expect(decodeKeyset("not a cursor!")).toBeNull();
    expect(decodeOffset(encodeOffset(50))).toEqual({ o: 50 });
    expect(decodeOffset(encodeOffset(-1))).toBeNull();
    expect(searchTerm('ana",id.eq.(x)*')).toBe("anaid.eq.x");
  });
});

describe("exactIlike", () => {
  it("escapes LIKE wildcards and refuses PostgREST's *", () => {
    expect(exactIlike("a_b%c@x.com")).toBe("a\\_b\\%c@x.com");
    expect(exactIlike("back\\slash@x.com")).toBe("back\\\\slash@x.com");
    expect(exactIlike("*@x.com")).toBeNull();
    expect(exactIlike("ana@x.com")).toBe("ana@x.com");
  });
});

describe("database errors", () => {
  it("maps codes to statuses without leaking internals", () => {
    expect(fromDatabase({ code: "23505", message: "duplicate key value violates unique constraint contacts_workspace_email" })).toMatchObject({ status: 409, code: "conflict" });
    expect(fromDatabase({ code: "P0001", message: "Too many background jobs this hour. Try again later." })).toMatchObject({ status: 429 });
    const unknown = fromDatabase({ code: "XX000", message: "internal detail" });
    expect(unknown.status).toBe(500);
    expect(unknown.message).not.toMatch(/internal detail/);
  });

  it("answers a record in another workspace exactly like a missing one", () => {
    const other = fromDatabase({ code: "23514", message: "That company belongs to another workspace." });
    const missing = fromDatabase({ code: "23503", message: "insert or update violates foreign key constraint" });
    expect(other).toMatchObject({ status: 422, message: missing.message });
    expect(other.message).not.toMatch(/another workspace/);
    expect(fromDatabase({ code: "42501", message: 'new row violates row-level security policy for table "contacts"' }).message).toBe("Not allowed.");
  });
});
