import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let outsider: string;
let rival: string;
let ws: string;
let rivalWs: string;
let journey: string;
let contact: string;

const newWorkspace = (userId: string, slug: string) =>
  as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace($1, $1) as id", [slug])).rows[0].id);

const one = async <T>(who: { userId?: string; role?: "authenticated" | "anon" | "service_role" }, sql: string, args: unknown[] = []) =>
  as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows[0]);

const status = async (id = journey) => (await one<{ status: string }>({ role: "service_role" }, "select status from public.journeys where id = $1", [id])).status;

const KEY = (n: number) => n.toString(16).padStart(64, "0");

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  member = await createUser(db, "e@example.com");
  // Not on the team.
  outsider = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  ws = await newWorkspace(owner, "acme");
  await joinTeam(db, rival, "admin");
  rivalWs = await newWorkspace(rival, "rival");
  await joinTeam(db, member, "member");
  journey = (
    await one<{ id: string }>(
      { userId: owner },
      "insert into public.journeys (workspace_id, name, kind, postal_address, created_by) values ($1, 'Welcome', 'welcome', '1 High St, Leeds', $2) returning id",
      [ws, owner],
    )
  ).id;
  await as(db, { userId: owner }, (tx) =>
    tx.query("insert into public.journey_steps (workspace_id, journey_id, position, subject, body) values ($1, $2, 0, 'Hi', 'Hello {{firstName}}')", [ws, journey]),
  );
  contact = (
    await one<{ id: string }>(
      { userId: owner },
      "insert into public.contacts (workspace_id, full_name, email, consent, kind) values ($1, 'Ana', 'Ana@Example.com', 'opted_in', 'consumer') returning id",
      [ws],
    )
  ).id;
});

describe("journeys", () => {
  it("keeps people outside the team out, and other workspaces' rows apart", async () => {
    const seen = await as(db, { userId: outsider }, async (tx) => ({
      journeys: (await tx.query("select id from public.journeys")).rows.length,
      steps: (await tx.query("select id from public.journey_steps")).rows.length,
    }));
    expect(seen).toEqual({ journeys: 0, steps: 0 });
    await expect(
      as(db, { userId: rival }, (tx) =>
        tx.query("insert into public.journey_steps (workspace_id, journey_id, body) values ($1, $2, 'x')", [rivalWs, journey]),
      ),
    ).rejects.toThrow(/another workspace/);
    await expect(
      as(db, { userId: outsider }, (tx) => tx.query("select public.request_journey_activation($1)", [journey])),
    ).rejects.toThrow(/not found/);
  });

  it("lets people outside the team neither read nor edit", async () => {
    const n = await as(db, { userId: outsider }, async (tx) => (await tx.query("select id from public.journeys")).rows.length);
    expect(n).toBe(0);
    // Every Member works in every workspace.
    expect(await as(db, { userId: member }, async (tx) => (await tx.query("select id from public.journeys")).rows.length)).toBe(1);
    await expect(
      as(db, { userId: outsider }, (tx) => tx.query("insert into public.journeys (workspace_id, name) values ($1, 'Nope')", [ws])),
    ).rejects.toThrow(/row-level security/);
    const updated = await as(db, { userId: outsider }, async (tx) => (await tx.query("update public.journey_steps set body = 'hacked' returning id")).rows.length);
    expect(updated).toBe(0);
    await expect(
      as(db, { userId: outsider }, (tx) =>
        tx.query("insert into public.journey_enrollments (workspace_id, journey_id, contact_id, created_by) values ($1, $2, $3, $4)", [ws, journey, contact, outsider]),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      as(db, { userId: outsider }, (tx) => tx.query("select public.request_journey_activation($1)", [journey])),
    ).rejects.toThrow(/not found/);
  });

  it("can't be switched on directly", async () => {
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("update public.journeys set status = 'active' where id = $1", [journey])),
    ).rejects.toThrow(/permission denied/);
    await expect(
      as(db, { userId: owner }, (tx) =>
        tx.query("insert into public.journeys (workspace_id, name, status) values ($1, 'Sneaky', 'active')", [ws]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("goes live only when an Owner or Admin approves the exact content", async () => {
    const appr = (await one<{ id: string }>({ userId: member }, "select public.request_journey_activation($1) as id", [journey])).id;
    expect(await status()).toBe("draft");
    const a = await one<{ kind: string; status: string }>({ userId: member }, "select kind, status from public.approvals where id = $1", [appr]);
    expect(a).toEqual({ kind: "journey.activate", status: "pending" });

    // Members ask; they can't approve.
    await expect(
      as(db, { userId: member }, (tx) => tx.query("select public.decide_approval($1, true)", [appr])),
    ).rejects.toThrow(/Only an Owner or Admin can approve/);
    expect(await status()).toBe("draft");

    // Editing after the request expires it.
    await as(db, { userId: member }, (tx) => tx.query("update public.journey_steps set body = 'Changed {{firstName}}' where journey_id = $1", [journey]));
    const expired = await one<{ status: string }>({ userId: owner }, "select status from public.approvals where id = $1", [appr]);
    expect(expired.status).toBe("expired");
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, true)", [appr]))).rejects.toThrow(/already decided/);
    expect(await status()).toBe("draft");

    // A fresh request approved by the owner turns it on.
    const appr2 = (await one<{ id: string }>({ userId: member }, "select public.request_journey_activation($1) as id", [journey])).id;
    await as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, true)", [appr2]));
    expect(await status()).toBe("active");

    // Active journeys are locked until paused.
    await expect(
      as(db, { userId: member }, (tx) => tx.query("update public.journey_steps set body = 'x' where journey_id = $1", [journey])),
    ).rejects.toThrow(/Pause the journey/);
    await as(db, { userId: member }, (tx) => tx.query("select public.pause_journey($1, 'Checking copy')", [journey]));
    expect(await status()).toBe("paused");
  });

  it("refuses rejected requests and journeys missing a postal address", async () => {
    const j2 = (await one<{ id: string }>({ userId: owner }, "insert into public.journeys (workspace_id, name) values ($1, 'No address') returning id", [ws])).id;
    await as(db, { userId: owner }, (tx) => tx.query("insert into public.journey_steps (workspace_id, journey_id, subject, body) values ($1, $2, 's', 'b')", [ws, j2]));
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.request_journey_activation($1)", [j2]))).rejects.toThrow(/postal address/);
    await as(db, { userId: owner }, (tx) => tx.query("update public.journeys set postal_address = '2 Low Rd' where id = $1", [j2]));
    const appr = (await one<{ id: string }>({ userId: owner }, "select public.request_journey_activation($1) as id", [j2])).id;
    await as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, false)", [appr]));
    expect(await status(j2)).toBe("draft");
  });

  it("lets only the service role claim due enrollments", async () => {
    const appr = (await one<{ id: string }>({ userId: owner }, "select public.request_journey_activation($1) as id", [journey])).id;
    await as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, true)", [appr]));
    await as(db, { userId: member }, (tx) =>
      tx.query("insert into public.journey_enrollments (workspace_id, journey_id, contact_id, created_by) values ($1, $2, $3, $4)", [ws, journey, contact, member]),
    );
    await expect(as(db, { userId: owner }, (tx) => tx.query("select * from public.claim_due_enrollments(10, 60)"))).rejects.toThrow(/permission denied/);
    const first = await as(db, { role: "service_role" }, async (tx) => (await tx.query("select * from public.claim_due_enrollments(10, 60)")).rows.length);
    expect(first).toBe(1);
    // Leased: a second runner gets nothing.
    const second = await as(db, { role: "service_role" }, async (tx) => (await tx.query("select * from public.claim_due_enrollments(10, 60)")).rows.length);
    expect(second).toBe(0);
  });

  it("writes one receipt per idempotency key, and members can't write receipts", async () => {
    const insert = (key: string) =>
      as(db, { role: "service_role" }, (tx) =>
        tx.query("insert into public.message_receipts (workspace_id, journey_id, contact_id, channel, to_address, idempotency_key) values ($1, $2, $3, 'email', 'ana@example.com', $4)", [ws, journey, contact, key]),
      );
    await insert(KEY(1));
    await expect(insert(KEY(1))).rejects.toThrow(/duplicate key/);
    await expect(
      as(db, { userId: owner }, (tx) =>
        tx.query("insert into public.message_receipts (workspace_id, channel, to_address, idempotency_key) values ($1, 'email', 'x@y.z', $2)", [ws, KEY(2)]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      as(db, { role: "service_role" }, (tx) =>
        tx.query("insert into public.message_receipts (workspace_id, channel, to_address, idempotency_key, status) values ($1, 'email', 'x@y.z', $2, 'skipped')", [ws, KEY(3)]),
      ),
    ).rejects.toThrow(/check constraint/);
    const rivalSees = await as(db, { userId: outsider }, async (tx) => (await tx.query("select id from public.message_receipts")).rows.length);
    expect(rivalSees).toBe(0);
  });

  it("suppresses bounced addresses from webhooks, once per event", async () => {
    await as(db, { role: "service_role" }, (tx) =>
      tx.query("update public.message_receipts set provider = 'resend', provider_message_id = 'msg_1', status = 'sent' where idempotency_key = $1", [KEY(1)]),
    );
    const rec = (id: string) =>
      one<{ ok: boolean }>({ role: "service_role" }, "select public.record_email_event('resend', $1, 'bounced', 'msg_1', 'ana@example.com') as ok", [id]);
    expect((await rec("evt_1")).ok).toBe(true);
    expect((await rec("evt_1")).ok).toBe(false);
    const out = await as(db, { userId: owner }, async (tx) => ({
      receipt: (await tx.query<{ status: string }>("select status from public.message_receipts where idempotency_key = $1", [KEY(1)])).rows[0].status,
      suppressed: (await tx.query<{ s: boolean }>("select public.is_suppressed($1, 'ana@example.com') as s", [ws])).rows[0].s,
    }));
    expect(out).toEqual({ receipt: "bounced", suppressed: true });
    await expect(
      as(db, { userId: owner }, (tx) => tx.query("select public.record_email_event('resend', 'e2', 'complained', 'msg_1', 'a@b.c')")),
    ).rejects.toThrow(/permission denied/);
  });

  it("unsubscribes through the public path and can't be undone by a member", async () => {
    const other = (
      await one<{ id: string }>({ userId: owner }, "insert into public.contacts (workspace_id, email, consent) values ($1, 'Bo@Example.com', 'opted_in') returning id", [ws])
    ).id;
    await as(db, { userId: owner }, (tx) =>
      tx.query("insert into public.journey_enrollments (workspace_id, journey_id, contact_id, created_by) values ($1, $2, $3, $4)", [ws, journey, other, owner]),
    );
    // Wrong workspace: nothing happens.
    expect((await one<{ name: string | null }>({ role: "service_role" }, "select public.unsubscribe_contact($1, $2) as name", [rivalWs, other])).name).toBeNull();
    const name = (await one<{ name: string }>({ role: "service_role" }, "select public.unsubscribe_contact($1, $2) as name", [ws, other])).name;
    expect(name).toBe("acme");
    // Idempotent.
    await as(db, { role: "service_role" }, (tx) => tx.query("select public.unsubscribe_contact($1, $2)", [ws, other]));
    // The unsubscribe link goes through the server (service role), never anon directly.
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.unsubscribe_contact($1, $2)", [ws, other]))).rejects.toThrow(/permission denied/);

    const out = await as(db, { userId: owner }, async (tx) => ({
      unsubscribed: (await tx.query<{ u: string | null }>("select unsubscribed_at as u from public.contacts where id = $1", [other])).rows[0].u !== null,
      suppressed: (await tx.query<{ s: boolean }>("select public.is_suppressed($1, 'bo@example.com') as s", [ws])).rows[0].s,
      enrollment: (await tx.query<{ state: string }>("select state from public.journey_enrollments where contact_id = $1", [other])).rows[0].state,
    }));
    expect(out).toEqual({ unsubscribed: true, suppressed: true, enrollment: "unsubscribed" });

    await expect(
      as(db, { userId: owner }, (tx) => tx.query("update public.contacts set unsubscribed_at = null where id = $1", [other])),
    ).rejects.toThrow(/opt in again themselves|permission denied/);
    // Anon can't read anything.
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select * from public.journeys"))).rejects.toThrow(/permission denied/);
  });

  it("lets a workspace with active journeys be deleted", async () => {
    await as(db, { role: "service_role" }, (tx) => tx.query("update public.journeys set status = 'active' where id = $1", [journey]));
    await as(db, { role: "service_role" }, (tx) => tx.query("delete from public.workspaces where id = $1", [ws]));
    const left = await one<{ n: number }>({ role: "service_role" }, "select count(*)::int as n from public.journey_steps");
    expect(left.n).toBe(0);
  });
});
