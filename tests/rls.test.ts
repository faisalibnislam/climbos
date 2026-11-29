import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let outsider: string;
let ws: string;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@example.com", "Olive Owner");
  editor = await createUser(db, "editor@example.com");
  viewer = await createUser(db, "viewer@example.com");
  outsider = await createUser(db, "outsider@example.com");

  ws = await as(db, { userId: owner }, async (tx) => {
    const { rows } = await tx.query<{ id: string }>("select public.create_workspace($1, $2) as id", [
      "Acme Skincare",
      "acme-skincare",
    ]);
    return rows[0].id;
  });
  // Membership changes in tests are set up by the server role, as the invite flow would.
  await as(db, { role: "service_role" }, (tx) =>
    tx.query(
      "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')",
      [ws, editor, viewer],
    ),
  );
});

describe("every table is protected", () => {
  it("has row-level security enabled on every table in the public schema", async () => {
    const { rows } = await db.query<{ relname: string }>(`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
    `);
    expect(rows.map((r) => r.relname)).toEqual([]);
  });

  it("gives signed-out visitors no table access at all", async () => {
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select * from public.workspaces"))).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe("workspaces", () => {
  it("creates the profile on sign-up", async () => {
    const { rows } = await db.query<{ full_name: string }>("select full_name from public.profiles where id = $1", [owner]);
    expect(rows[0].full_name).toBe("Olive Owner");
  });

  it("makes the creator the owner", async () => {
    const role = await as(db, { userId: owner }, async (tx) => {
      const { rows } = await tx.query<{ r: string }>("select public.workspace_role_of($1) as r", [ws]);
      return rows[0].r;
    });
    expect(role).toBe("owner");
  });

  it("hides a workspace and its data from people outside it", async () => {
    const seen = await as(db, { userId: outsider }, async (tx) => {
      const a = await tx.query("select * from public.workspaces where id = $1", [ws]);
      const b = await tx.query("select * from public.business_profiles where workspace_id = $1", [ws]);
      const c = await tx.query("select * from public.workspace_members where workspace_id = $1", [ws]);
      return a.rows.length + b.rows.length + c.rows.length;
    });
    expect(seen).toBe(0);
  });

  it("does not let outsiders change a workspace", async () => {
    const changed = await as(db, { userId: outsider }, async (tx) => {
      const r = await tx.query("update public.business_profiles set goal = 'hijack' where workspace_id = $1", [ws]);
      return r.affectedRows;
    });
    expect(changed).toBe(0);
  });

  it("lets editors but not viewers edit the business profile", async () => {
    const byViewer = await as(db, { userId: viewer }, async (tx) => {
      const r = await tx.query("update public.business_profiles set goal = 'viewer goal' where workspace_id = $1", [ws]);
      return r.affectedRows;
    });
    const byEditor = await as(db, { userId: editor }, async (tx) => {
      const r = await tx.query(
        "update public.business_profiles set goal = '100 new customers by March' where workspace_id = $1",
        [ws],
      );
      return r.affectedRows;
    });
    expect(byViewer).toBe(0);
    expect(byEditor).toBe(1);
  });

  it("only lets owners rename a workspace", async () => {
    const byEditor = await as(db, { userId: editor }, async (tx) => {
      const r = await tx.query("update public.workspaces set name = 'Renamed' where id = $1", [ws]);
      return r.affectedRows;
    });
    expect(byEditor).toBe(0);
  });

  it("keeps at least one owner", async () => {
    await expect(
      as(db, { userId: owner }, (tx) =>
        tx.query("update public.workspace_members set role = 'editor' where workspace_id = $1 and user_id = $2", [
          ws,
          owner,
        ]),
      ),
    ).rejects.toThrow(/at least one owner/);
  });
});

describe("invites", () => {
  it("only lets owners invite, and never as owner", async () => {
    await expect(
      as(db, { userId: editor }, (tx) =>
        tx.query("select public.create_invite($1, 'x@example.com', 'viewer', 'hash-e')", [ws]),
      ),
    ).rejects.toThrow(/Only owners/);
    await expect(
      as(db, { userId: owner }, (tx) =>
        tx.query("select public.create_invite($1, 'x@example.com', 'owner', 'hash-o')", [ws]),
      ),
    ).rejects.toThrow(/editors or viewers/);
  });

  it("lets only the invited email address join, once", async () => {
    const newbie = await createUser(db, "newbie@example.com");
    await as(db, { userId: owner }, (tx) =>
      tx.query("select public.create_invite($1, ' Newbie@Example.com ', 'editor', 'hash-1')", [ws]),
    );

    await expect(
      as(db, { userId: outsider }, (tx) => tx.query("select public.accept_invite('hash-1')")),
    ).rejects.toThrow(/different email/);

    await as(db, { userId: newbie }, (tx) => tx.query("select public.accept_invite('hash-1')"));
    const role = await as(db, { userId: newbie }, async (tx) => {
      const { rows } = await tx.query<{ r: string }>("select public.workspace_role_of($1) as r", [ws]);
      return rows[0].r;
    });
    expect(role).toBe("editor");

    await expect(
      as(db, { userId: newbie }, (tx) => tx.query("select public.accept_invite('hash-1')")),
    ).rejects.toThrow(/expired or was already used/);
  });
});

describe("approvals", () => {
  let approval: string;

  beforeAll(async () => {
    approval = await as(db, { role: "service_role" }, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        "insert into public.approvals (workspace_id, kind, title, payload, payload_hash, estimated_cost_cents) values ($1, 'email.send', 'Send win-back email to 212 lapsed customers', '{}', 'h1', 0) returning id",
        [ws],
      );
      return rows[0].id;
    });
  });

  it("does not let viewers decide", async () => {
    await expect(
      as(db, { userId: viewer }, (tx) => tx.query("select public.decide_approval($1, true)", [approval])),
    ).rejects.toThrow(/Only owners and editors/);
  });

  it("does not let outsiders see or decide", async () => {
    await expect(
      as(db, { userId: outsider }, (tx) => tx.query("select public.decide_approval($1, true)", [approval])),
    ).rejects.toThrow(/not found/);
  });

  it("lets an editor approve once, and records it in the audit log", async () => {
    await as(db, { userId: editor }, (tx) => tx.query("select public.decide_approval($1, true, 'Looks good')", [approval]));
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, false)", [approval])),
    ).rejects.toThrow(/already decided/);

    const ownerSees = await as(db, { userId: owner }, async (tx) => {
      const { rows } = await tx.query<{ action: string; actor_id: string }>(
        "select action, actor_id from public.audit_log where target_id = $1",
        [approval],
      );
      return rows;
    });
    expect(ownerSees).toEqual([{ action: "approval.approved", actor_id: editor }]);

    const editorSees = await as(db, { userId: editor }, async (tx) => {
      const { rows } = await tx.query("select * from public.audit_log where workspace_id = $1", [ws]);
      return rows.length;
    });
    expect(editorSees).toBe(0);
  });

  it("does not let members insert approvals or audit rows directly", async () => {
    await expect(
      as(db, { userId: owner }, (tx) =>
        tx.query("insert into public.approvals (workspace_id, kind, title, payload_hash) values ($1, 'x', 'x', 'x')", [ws]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("insert into public.audit_log (workspace_id, action) values ($1, 'x')", [ws])),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("credits", () => {
  it("sums the ledger for members only, and only the server can write it", async () => {
    await as(db, { role: "service_role" }, (tx) =>
      tx.query(
        "insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 500, 'plan.monthly', 'polar:inv_1'), ($1, -40, 'ai.strategy', 'run:1')",
        [ws],
      ),
    );
    const balance = await as(db, { userId: viewer }, async (tx) => {
      const { rows } = await tx.query<{ b: string }>("select public.credit_balance($1) as b", [ws]);
      return Number(rows[0].b);
    });
    const forOutsider = await as(db, { userId: outsider }, async (tx) => {
      const { rows } = await tx.query<{ b: string | null }>("select public.credit_balance($1) as b", [ws]);
      return rows[0].b;
    });
    expect(balance).toBe(460);
    expect(forOutsider).toBeNull();
    await expect(
      as(db, { userId: owner }, (tx) =>
        tx.query("insert into public.credit_ledger (workspace_id, delta, reason) values ($1, 1000000, 'free money')", [ws]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("charges each external reference only once", async () => {
    await expect(
      as(db, { role: "service_role" }, (tx) =>
        tx.query("insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 500, 'plan.monthly', 'polar:inv_1')", [ws]),
      ),
    ).rejects.toThrow(/duplicate key/);
  });
});
