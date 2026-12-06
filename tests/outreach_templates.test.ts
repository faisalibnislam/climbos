// Outreach templates (supabase/migrations/20261227200300_outreach_templates.sql, gap G25): the team reads and writes
// its own; nobody else sees them; names are unique per workspace.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let stranger: string;
let ws: string;

const run = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => as(db, { userId }, async (tx) => (await tx.query<T>(sql, params)).rows);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.test");
  member = await createUser(db, "member@acme.test");
  stranger = await createUser(db, "someone@else.test");
  ws = (await run<{ id: string }>(owner, "select public.create_workspace('Acme', 'acme') as id"))[0]!.id;
  await joinTeam(db, member, "member");
});

describe("outreach templates", () => {
  it("are written and read by the team, and hidden from everyone else", async () => {
    const [t] = await run<{ id: string; name: string; created_by: string }>(
      member,
      "insert into public.outreach_templates (workspace_id, name, kind, subject, body) values ($1, '  Dentists   intro ', 'email', 'Quick question', 'Hi {{first_name|there}}') returning id, name, created_by",
      [ws],
    );
    expect(t).toMatchObject({ name: "Dentists intro", created_by: member });
    expect(await run(owner, "select name from public.outreach_templates where workspace_id = $1", [ws])).toEqual([{ name: "Dentists intro" }]);
    expect(await run(stranger, "select name from public.outreach_templates")).toEqual([]);
    await expect(run(stranger, "insert into public.outreach_templates (workspace_id, name, body) values ($1, 'x', 'y')", [ws])).rejects.toThrow();
    await expect(run(member, "insert into public.outreach_templates (workspace_id, name, body) values ($1, 'Dentists intro', 'again')", [ws])).rejects.toThrow();
    await expect(run(member, "insert into public.outreach_templates (workspace_id, name, subject, body) values ($1, 'Two lines', E'a\\nb', 'x')", [ws])).rejects.toThrow();
    expect(await run(owner, "update public.outreach_templates set body = 'Hello' where id = $1 returning body", [t!.id])).toEqual([{ body: "Hello" }]);
    expect(await run(stranger, "delete from public.outreach_templates where id = $1 returning id", [t!.id])).toEqual([]);
    expect(await run(member, "delete from public.outreach_templates where id = $1 returning id", [t!.id])).toEqual([{ id: t!.id }]);
  });
});
