import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let viewer: string;
let rival: string;
let outsider: string;
let ws: string;
let rivalWs: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const q = async <T>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
const svc = <T>(sql: string, params: unknown[] = []) => q<T>({ role: "service_role" }, sql, params);
type Hit = { kind: string; id: string; title: string; subtitle: string | null; parent_id: string | null };
const search = (user: string, w: string, term: string) => q<Hit>({ userId: user }, "select * from public.search_workspace($1, $2)", [w, term]);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = (await q<{ id: string }>({ userId: owner }, "select public.create_workspace('Acme','acme') as id"))[0]!.id;
  // The owner is the team's Owner; the rival an Admin on the same team, the viewer a Member, the outsider on none.
  await joinTeam(db, rival, "admin");
  rivalWs = (await q<{ id: string }>({ userId: rival }, "select public.create_workspace('Rival','rival') as id"))[0]!.id;
  await svc("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]);

  const [co] = await svc<{ id: string }>("insert into public.companies (workspace_id, name, domain) values ($1, 'Orbit Dental', 'orbitdental.com') returning id", [ws]);
  await svc("insert into public.contacts (workspace_id, company_id, full_name, email) values ($1, $2, 'Olive Orbit', 'olive@orbitdental.com')", [ws, co!.id]);
  await svc("insert into public.deals (workspace_id, title, company_id) values ($1, 'Orbit retainer', $2)", [ws, co!.id]);
  await svc("insert into public.partners (workspace_id, name) values ($1, 'Orbital Creator')", [ws]);
  await svc("insert into public.journeys (workspace_id, name) values ($1, 'Orbit welcome')", [ws]);
  await svc("insert into public.content_items (workspace_id, title) values ($1, 'Orbit launch post')", [ws]);
  await svc("insert into public.landing_pages (workspace_id, slug, title) values ($1, 'orbit', 'Orbit offer')", [ws]);
  await svc(
    `insert into public.experiments (workspace_id, name, hypothesis, metric_name, variations)
     values ($1, 'Orbit headline', 'A shorter headline gets more sign-ups.', 'Sign-ups', $2)`,
    [ws, JSON.stringify([{ key: "a", name: "Control", weight: 0.5 }, { key: "b", name: "Short", weight: 0.5 }])],
  );
  const [audit] = await svc<{ id: string }>("insert into public.site_audits (workspace_id, url, status) values ($1, 'https://acme.test', 'done') returning id", [ws]);
  await svc(
    `insert into public.plan_items (workspace_id, audit_id, key, module, title, why, evidence, effort, impact, confidence, rank)
     values ($1, $2, 'k1', 'seo', 'Fix Orbit page titles', 'Titles are missing.', '[{"kind":"page"}]', 'low', '{}', 'high', 1)`,
    [ws, audit!.id],
  );
  // The rival has a matching company that must never show up in Acme's search.
  await svc("insert into public.companies (workspace_id, name) values ($1, 'Orbit Rival Ltd')", [rivalWs]);
});

describe("search_workspace", () => {
  it("finds every kind of thing in the workspace, for any member", async () => {
    const hits = await search(viewer, ws, "orbit");
    expect(new Set(hits.map((h) => h.kind))).toEqual(
      new Set(["company", "contact", "deal", "partner", "journey", "content", "page", "experiment", "plan_item"]),
    );
    expect(hits.find((h) => h.kind === "contact")).toMatchObject({ title: "Olive Orbit", subtitle: "olive@orbitdental.com" });
    expect(hits.find((h) => h.kind === "contact")!.parent_id).toBe(hits.find((h) => h.kind === "company")!.id);
    expect(hits.some((h) => h.title.includes("Rival"))).toBe(false);
  });

  it("returns nothing to people who aren't on the team, and to anon", async () => {
    expect(await search(outsider, ws, "orbit")).toHaveLength(0);
    await expect(q({ role: "anon" }, "select * from public.search_workspace($1, 'orbit')", [ws])).rejects.toThrow(/permission denied/);
  });

  it("treats wildcards as plain text and ignores empty or very long terms", async () => {
    expect(await search(owner, ws, "%")).toHaveLength(0);
    expect(await search(owner, ws, "_")).toHaveLength(0);
    expect(await search(owner, ws, "   ")).toHaveLength(0);
    expect(await search(owner, ws, "o".repeat(101))).toHaveLength(0);
  });

  it("caps rows per kind and ranks prefix matches first", async () => {
    for (let i = 0; i < 8; i++) await svc("insert into public.companies (workspace_id, name) values ($1, $2)", [ws, `Zeta ${i} Orbit`]);
    const hits = (await search(owner, ws, "orbit")).filter((h) => h.kind === "company");
    expect(hits).toHaveLength(5);
    expect(hits[0]!.title).toBe("Orbit Dental");
    const three = await q<Hit>({ userId: owner }, "select * from public.search_workspace($1, 'orbit', 3) where kind = 'company'", [ws]);
    expect(three).toHaveLength(3);
  });
});

describe("my_workspace_summaries", () => {
  it("counts visits, new contacts and pending approvals per workspace, for everyone on the team", async () => {
    await svc(
      "insert into public.daily_facts (workspace_id, date, metric, value, source) values ($1, current_date - 1, 'sessions', 120, 'google'), ($1, current_date - 40, 'sessions', 999, 'google')",
      [ws],
    );
    await svc("insert into public.approvals (workspace_id, kind, title, payload_hash) values ($1, 'test', 'Check this', 'h')", [ws]);
    const mine = await q<{ workspace_id: string; visits_30d: string; leads_30d: number; pending_approvals: number }>({ userId: owner }, "select * from public.my_workspace_summaries()");
    expect(mine.map((r) => r.workspace_id).sort()).toEqual([ws, rivalWs].sort());
    const acme = mine.find((r) => r.workspace_id === ws)!;
    expect(acme).toMatchObject({ workspace_id: ws, leads_30d: 1, pending_approvals: 1 });
    expect(Number(acme.visits_30d)).toBe(120);
    expect(mine.find((r) => r.workspace_id === rivalWs)).toMatchObject({ pending_approvals: 0 });
    const theirs = await q<{ workspace_id: string }>({ userId: rival }, "select * from public.my_workspace_summaries()");
    expect(theirs.map((r) => r.workspace_id).sort()).toEqual([ws, rivalWs].sort());
    expect(await q({ userId: outsider }, "select * from public.my_workspace_summaries()")).toEqual([]);
    await expect(q({ role: "anon" }, "select * from public.my_workspace_summaries()")).rejects.toThrow(/permission denied/);
  });
});

describe("sending_domains", () => {
  it("lets the admin console add domains, members read, and nobody else write", async () => {
    // Sending domains are set up from the admin console (migration 20261129320000): members can't write them.
    await expect(
      q({ userId: owner }, "insert into public.sending_domains (workspace_id, domain, from_local) values ($1, 'x.acme.test', 'hello')", [ws]),
    ).rejects.toThrow(/permission denied/);
    const [row] = await svc<{ id: string; domain: string; status: string }>(
      "insert into public.sending_domains (workspace_id, domain, from_local) values ($1, 'Mail.Acme.test', 'Hello') returning id, domain, status",
      [ws],
    );
    expect(row).toMatchObject({ domain: "mail.acme.test", status: "not_started" });
    expect(await q({ userId: viewer }, "select id from public.sending_domains where id = $1", [row!.id])).toHaveLength(1);
    expect(await q({ userId: outsider }, "select id from public.sending_domains where id = $1", [row!.id])).toHaveLength(0);
    await expect(q({ userId: viewer }, "insert into public.sending_domains (workspace_id, domain) values ($1, 'x.acme.test')", [ws])).rejects.toThrow(/permission denied/);
    await expect(q({ userId: owner }, "delete from public.sending_domains where id = $1 returning id", [row!.id])).rejects.toThrow(/permission denied/);
    const [audit] = await svc<{ n: number }>("select count(*)::int as n from public.audit_log where action = 'sending_domain.added'");
    expect(audit!.n).toBe(1);
  });

  it("only lets the server record status, and checks domains and addresses", async () => {
    const [row] = await svc<{ id: string }>("insert into public.sending_domains (workspace_id, domain) values ($1, 'news.acme.test') returning id", [ws]);
    await expect(q({ userId: owner }, "update public.sending_domains set status = 'verified', verified_at = now() where id = $1", [row!.id])).rejects.toThrow(/permission denied/);
    await expect(q({ userId: owner }, "update public.sending_domains set records = '[]' where id = $1", [row!.id])).rejects.toThrow(/permission denied/);
    await expect(q({ userId: owner }, "update public.sending_domains set from_local = 'team' where id = $1", [row!.id])).rejects.toThrow(/permission denied/);
    await svc("update public.sending_domains set from_local = 'Team' where id = $1", [row!.id]);
    await expect(svc("update public.sending_domains set from_local = 'no spaces' where id = $1", [row!.id])).rejects.toThrow(/check constraint/);
    for (const bad of ["acme", "-acme.test", "acme..test", "http://acme.test", "a".repeat(64) + ".test"]) {
      await expect(svc("insert into public.sending_domains (workspace_id, domain) values ($1, $2)", [ws, bad])).rejects.toThrow(/check constraint/);
    }
    await expect(svc("update public.sending_domains set status = 'verified' where id = $1", [row!.id])).rejects.toThrow(/check constraint/);
    await expect(svc("update public.sending_domains set domain = 'other.test' where id = $1", [row!.id])).rejects.toThrow(/can't be moved/);
  });

  it("gives the runner the verified address, and only once verified", async () => {
    const from = async () => (await svc<{ a: string | null }>("select public.workspace_from_address($1) as a", [ws]))[0]!.a;
    expect(await from()).toBeNull();
    const [d] = await svc<{ id: string }>("select id from public.sending_domains where workspace_id = $1 and domain = 'news.acme.test'", [ws]);
    await svc("update public.sending_domains set status = 'pending', provider_id = 'd_1' where id = $1", [d!.id]);
    expect(await from()).toBeNull();
    await svc("update public.sending_domains set status = 'verified', verified_at = now() where id = $1", [d!.id]);
    expect(await from()).toBe("team@news.acme.test");
    await expect(q({ userId: owner }, "select public.workspace_from_address($1)", [ws])).rejects.toThrow(/permission denied/);
    const [log] = await svc<{ n: number }>("select count(*)::int as n from public.audit_log where action = 'sending_domain.status'");
    expect(log!.n).toBe(2);
  });

  it("goes with the workspace when it is deleted", async () => {
    const tmp = (await q<{ id: string }>({ userId: rival }, "select public.create_workspace('Temp','temp') as id"))[0]!.id;
    await svc("insert into public.sending_domains (workspace_id, domain) values ($1, 'temp.test')", [tmp]);
    await svc("delete from public.workspaces where id = $1", [tmp]);
    expect(await svc("select id from public.sending_domains where workspace_id = $1", [tmp])).toHaveLength(0);
  });
});
