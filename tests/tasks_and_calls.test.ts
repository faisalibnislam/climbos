// Tasks and reminders, and logged calls and meetings (supabase/migrations/20261226500300_tasks_and_logged_calls.sql):
// the opportunity tasks move in without losing anything, tasks link to every page they belong to, a due task
// reminds its assignee once (again after a snooze), and a logged call or meeting moves "Last contacted" for each
// attendee, can be changed or deleted by its author or an Owner or Admin, and works last contacted out again.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { applyMigrations, as, createUser, freshDatabase, joinTeam } from "./db";

const MIGRATION = "20261226500300_tasks_and_logged_calls.sql";

type Who = { userId?: string; role?: "service_role" };
const svc: Who = { role: "service_role" };

describe("the opportunity tasks move in", () => {
  let db: PGlite;
  afterAll(() => db?.close());

  it("keeps every task with its id, status, people and dates, and the old calls still work", async () => {
    db = await freshDatabase({ before: MIGRATION });
    const owner = await createUser(db, "o@example.com");
    const ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
    const company = (await db.query<{ id: string }>("insert into public.companies (workspace_id, name) values ($1, 'Acme') returning id", [ws])).rows[0]!.id;
    const person = (await db.query<{ id: string }>("insert into public.contacts (workspace_id, company_id, full_name) values ($1, $2, 'Ana Lee') returning id", [ws, company])).rows[0]!.id;
    const opp = (await db.query<{ id: string }>("insert into public.opportunities (workspace_id, company_id, contact_id, problem, problem_key, evidence_ids, score) values ($1, $2, $3, 'Legacy ERP', 'legacy-erp', array[gen_random_uuid()], 70) returning id", [ws, company, person])).rows[0]!.id;
    const open = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_opportunity_task($1, 'Call about the ERP') as id", [opp])).rows[0]!.id);
    const done = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_opportunity_task($1, 'Send the case study') as id", [opp])).rows[0]!.id);
    await as(db, { userId: owner }, (tx) => tx.query("select public.set_opportunity_task_done($1, true)", [done]));
    const before = (await db.query<Record<string, unknown>>("select id, title, status, assignee, created_by, contact_id, company_id, created_at, done_at from public.opportunity_tasks order by title")).rows;
    expect(before).toHaveLength(2);

    await applyMigrations(db, MIGRATION);

    const after = (await db.query<Record<string, unknown>>("select id, title, status, assignee, created_by, contact_id, company_id, created_at, done_at from public.tasks order by title")).rows;
    expect(after).toEqual(before);
    const moved = (await db.query<{ opportunity_id: string; source: string; due_at: string | null }>("select opportunity_id, source, due_at from public.tasks")).rows;
    expect(moved.every((t) => t.opportunity_id === opp && t.source === "opportunity" && t.due_at === null)).toBe(true);
    expect((await db.query("select to_regclass('public.opportunity_tasks') as t")).rows[0]).toEqual({ t: null });
    // The opportunity page's calls keep their names and arguments.
    await as(db, { userId: owner }, (tx) => tx.query("select public.set_opportunity_task_done($1, false)", [done]));
    const third = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_opportunity_task($1, 'Book a demo') as id", [opp])).rows[0]!.id);
    const rows = (await db.query<{ id: string; status: string }>("select id, status from public.tasks where opportunity_id = $1 order by title", [opp])).rows;
    expect(rows).toEqual([
      { id: third, status: "open" },
      { id: open, status: "open" },
      { id: done, status: "open" },
    ]);
  });
});

describe("tasks, reminders and logged calls", () => {
  let db: PGlite;
  let owner: string;
  let admin: string;
  let member: string;
  let other: string;
  let outsider: string;
  let ws: string;
  let elsewhere: string;
  let acme: string;
  let ana: string;
  let ben: string;
  let deal: string;

  const q = async <T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);
  const one = async <T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) => (await q<T>(who, sql, params))[0]!;
  const createTask = (who: Who, title: string, o: { due?: string | null; assignee?: string; contact?: string; company?: string; deal?: string; notes?: string } = {}) =>
    one<{ id: string }>(who, "select public.create_task($1, $2, $3, $4, $5, $6, $7, $8) as id", [ws, title, o.due ?? null, o.notes ?? null, o.assignee ?? null, o.contact ?? null, o.company ?? null, o.deal ?? null]).then((r) => r.id);
  const logIt = (who: Who, kind: string, at: string, o: { outcome?: string; attendees?: string[]; company?: string; deal?: string; duration?: number; notes?: string; followUp?: unknown } = {}) =>
    one<{ r: { id: number; task_id: string | null } }>(who, "select public.log_interaction($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as r", [
      ws,
      kind,
      at,
      o.duration ?? null,
      o.outcome ?? null,
      o.notes ?? null,
      o.attendees ?? null,
      o.company ?? null,
      o.deal ?? null,
      o.followUp ? JSON.stringify(o.followUp) : null,
    ]).then((x) => x.r);
  const lastContacted = async () => {
    const p = await q<{ full_name: string; last_contacted_at: string | null }>(svc, "select full_name, last_contacted_at::text from public.contacts where workspace_id = $1 order by full_name", [ws]);
    const c = await one<{ last_contacted_at: string | null }>(svc, "select last_contacted_at::text from public.companies where id = $1", [acme]);
    return { ...Object.fromEntries(p.map((r) => [r.full_name, r.last_contacted_at])), Acme: c.last_contacted_at };
  };
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

  beforeAll(async () => {
    db = await freshDatabase();
    owner = await createUser(db, "o@example.com");
    admin = await createUser(db, "a@example.com");
    member = await createUser(db, "m@example.com");
    other = await createUser(db, "m2@example.com");
    outsider = await createUser(db, "x@example.com");
    ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
    elsewhere = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('other', 'other') as id")).rows[0]!.id);
    await joinTeam(db, admin, "admin");
    await joinTeam(db, member, "member");
    await joinTeam(db, other, "member");
  });
  afterAll(() => db?.close());

  beforeEach(async () => {
    await q(svc, "delete from public.notifications");
    await q(svc, "delete from public.tasks");
    await q(svc, "delete from public.activities");
    await q(svc, "delete from public.deals");
    await q(svc, "delete from public.contacts");
    await q(svc, "delete from public.companies");
    acme = (await one<{ id: string }>(svc, "insert into public.companies (workspace_id, name) values ($1, 'Acme') returning id", [ws])).id;
    ana = (await one<{ id: string }>(svc, "insert into public.contacts (workspace_id, company_id, full_name) values ($1, $2, 'Ana Lee') returning id", [ws, acme])).id;
    ben = (await one<{ id: string }>(svc, "insert into public.contacts (workspace_id, company_id, full_name) values ($1, $2, 'Ben Ode') returning id", [ws, acme])).id;
    deal = (await one<{ id: string }>(svc, "insert into public.deals (workspace_id, title, company_id, contact_id) values ($1, 'Acme rollout', $2, $3) returning id", [ws, acme, ben])).id;
  });

  describe("tasks", () => {
    it("are for the person who made them by default and show on every page they belong to", async () => {
      const id = await createTask({ userId: member }, "  Call   back  ", { due: ago(-24), contact: ana, notes: "About pricing" });
      const t = await one(svc, "select title, notes, assignee, created_by, contact_id, company_id, status, source from public.tasks where id = $1", [id]);
      expect(t).toEqual({ title: "Call back", notes: "About pricing", assignee: member, created_by: member, contact_id: ana, company_id: acme, status: "open", source: "manual" });
      // A deal's task picks up its company and person.
      const d = await createTask({ userId: member }, "Send the contract", { deal, assignee: admin });
      expect(await one(svc, "select assignee, deal_id, company_id, contact_id from public.tasks where id = $1", [d])).toEqual({ assignee: admin, deal_id: deal, company_id: acme, contact_id: ben });
      // Everyone on the team sees them; nobody else does.
      expect(await q({ userId: other }, "select id from public.tasks where company_id = $1 order by created_at", [acme])).toHaveLength(2);
      expect(await q({ userId: outsider }, "select id from public.tasks")).toHaveLength(0);
    });

    it("refuse bad input, outsiders, other workspaces' records and direct writes", async () => {
      await expect(createTask({ userId: member }, " x ")).rejects.toThrow(/Say what the task is/);
      await expect(createTask({ userId: outsider }, "Call back")).rejects.toThrow(/Only people on the team/);
      await expect(createTask({ userId: member }, "Call back", { assignee: outsider })).rejects.toThrow(/someone on the team/);
      const away = (await one<{ id: string }>(svc, "insert into public.companies (workspace_id, name) values ($1, 'Away') returning id", [elsewhere])).id;
      await expect(createTask({ userId: member }, "Call back", { company: away })).rejects.toThrow(/another workspace/);
      await expect(q({ userId: member }, "insert into public.tasks (workspace_id, title) values ($1, 'Sneaky')", [ws])).rejects.toThrow(/permission denied/);
      const id = await createTask({ userId: member }, "Call back");
      await expect(q({ userId: member }, "update public.tasks set title = 'x' where id = $1", [id])).rejects.toThrow(/permission denied/);
    });

    it("change, complete, reopen, and delete only for their author, assignee or an Owner or Admin", async () => {
      const id = await createTask({ userId: member }, "Call back", { assignee: other });
      await q({ userId: owner }, "select public.update_task($1, $2::jsonb)", [id, JSON.stringify({ title: "Call Ana back", notes: "", assignee: member, company_id: acme })]);
      expect(await one(svc, "select title, notes, assignee, company_id from public.tasks where id = $1", [id])).toEqual({ title: "Call Ana back", notes: null, assignee: member, company_id: acme });
      await expect(q({ userId: member }, "select public.update_task($1, '{\"status\": \"done\"}'::jsonb)", [id])).rejects.toThrow(/Unknown change/);
      await expect(q({ userId: member }, "select public.update_task($1, '{\"due_at\": \"soon\"}'::jsonb)", [id])).rejects.toThrow(/isn't valid/);

      await q({ userId: other }, "select public.set_task_done($1, true)", [id]);
      const done = await one<{ status: string; done_by: string; done_at: string | null }>(svc, "select status, done_by, done_at from public.tasks where id = $1", [id]);
      expect([done.status, done.done_by, !!done.done_at]).toEqual(["done", other, true]);
      await q({ userId: member }, "select public.set_task_done($1, false)", [id]);
      expect(await one(svc, "select status, done_by, done_at from public.tasks where id = $1", [id])).toEqual({ status: "open", done_by: null, done_at: null });

      // other is neither its author nor its assignee any more; a Member can't, an Admin can.
      await expect(q({ userId: other }, "select public.delete_task($1)", [id])).rejects.toThrow(/Only whoever made it/);
      await q({ userId: admin }, "select public.delete_task($1)", [id]);
      expect(await q(svc, "select 1 from public.tasks where id = $1", [id])).toHaveLength(0);
      const mine = await createTask({ userId: member }, "Mine");
      await q({ userId: member }, "select public.delete_task($1)", [mine]);
      expect(await q(svc, "select 1 from public.tasks where id = $1", [mine])).toHaveLength(0);
    });

    it("remind once when due, to the assignee, and again after a snooze", async () => {
      const due = await createTask({ userId: member }, "Call Ana", { due: ago(0.1), contact: ana, assignee: admin });
      const later = await createTask({ userId: member }, "Next week", { due: ago(-100) });
      const done = await createTask({ userId: member }, "Already done", { due: ago(1) });
      await q({ userId: member }, "select public.set_task_done($1, true)", [done]);
      await createTask({ userId: member }, "No date");

      expect((await one<{ n: number }>(svc, "select public.send_task_reminders() as n")).n).toBe(1);
      const sent = await q<{ user_id: string; kind: string; title: string; body: string | null; link: string }>(svc, "select user_id, kind, title, body, link from public.notifications");
      expect(sent).toEqual([{ user_id: admin, kind: "task.due", title: "Task due: Call Ana", body: "Ana Lee, Acme", link: `/app/acme/tasks?task=${due}` }]);
      // Once only.
      expect((await one<{ n: number }>(svc, "select public.send_task_reminders() as n")).n).toBe(0);
      // A snooze (a new due time) reminds again when that time comes; the same time doesn't.
      await q({ userId: admin }, "select public.update_task($1, $2::jsonb)", [due, JSON.stringify({ due_at: ago(0.05) })]);
      await q({ userId: admin }, "select public.update_task($1, $2::jsonb)", [later, JSON.stringify({ title: "Next week, really" })]);
      expect((await one<{ n: number }>(svc, "select public.send_task_reminders() as n")).n).toBe(1);
      expect(await q(svc, "select 1 from public.notifications")).toHaveLength(2);
      // Only the job runner sends them.
      await expect(q({ userId: owner }, "select public.send_task_reminders()")).rejects.toThrow(/permission denied/);
    });
  });

  describe("logged calls and meetings", () => {
    it("show on the person and company and move last contacted for every attendee, never into the future", async () => {
      const at = ago(2);
      const r = await logIt({ userId: member }, "meeting", at, { outcome: "held", attendees: [ana, ben, ana], duration: 30, notes: "Went well" });
      const a = await one<{ kind: string; title: string; contact_id: string; company_id: string; actor_id: string; details: Record<string, unknown>; at: string }>(
        svc,
        "select kind, title, contact_id, company_id, actor_id, details, created_at::text as at from public.activities where id = $1",
        [r.id],
      );
      expect(a).toMatchObject({ kind: "meeting", title: "Meeting with Ana Lee and 1 other: held", contact_id: ana, company_id: acme, actor_id: member });
      expect(a.details).toEqual({ outcome: "held", duration_min: 30, notes: "Went well", attendees: [ana, ben] });
      const lc = await lastContacted();
      expect(new Date(lc["Ana Lee"]!).toISOString()).toBe(at);
      expect(new Date(lc["Ben Ode"]!).toISOString()).toBe(at);
      expect(new Date(lc.Acme!).toISOString()).toBe(at);
      // Ben's page finds it through the attendees.
      expect(await q(svc, "select id from public.activities where details -> 'attendees' ? $1", [ben])).toHaveLength(1);
      await expect(logIt({ userId: member }, "call", ago(-1), { attendees: [ana] })).rejects.toThrow(/already happened/);
      await expect(logIt({ userId: member }, "call", at, { outcome: "held", attendees: [ana] })).rejects.toThrow(/outcomes offered/);
      await expect(logIt({ userId: member }, "lunch", at, { attendees: [ana] })).rejects.toThrow(/call or a meeting/);
      await expect(logIt({ userId: member }, "call", at)).rejects.toThrow(/person, a company or a deal/);
      await expect(logIt({ userId: outsider }, "call", at, { attendees: [ana] })).rejects.toThrow(/Only people on the team/);
    });

    it("on a company or a deal, with a follow-up task", async () => {
      const r = await logIt({ userId: member }, "call", ago(1), { company: acme, outcome: "no_answer", followUp: { title: "Try again", due_at: ago(-24), assignee: other } });
      expect(r.task_id).toBeTruthy();
      expect(await one(svc, "select title, contact_id, company_id, assignee, source, details from public.tasks where id = $1", [r.task_id])).toEqual({
        title: "Try again",
        contact_id: null,
        company_id: acme,
        assignee: other,
        source: "call",
        details: { activity_id: r.id },
      });
      expect(await one(svc, "select title, details ->> 'follow_up_task_id' as t from public.activities where id = $1", [r.id])).toEqual({ title: "Call: no answer", t: r.task_id });
      const onDeal = await logIt({ userId: member }, "call", ago(1), { deal, outcome: "connected" });
      expect(await one(svc, "select deal_id, contact_id, company_id, title from public.activities where id = $1", [onDeal.id])).toEqual({ deal_id: deal, contact_id: ben, company_id: acme, title: "Call with Ben Ode: connected" });
    });

    it("change and delete for the author or an Owner or Admin, and last contacted is worked out again", async () => {
      const early = ago(48);
      const late = ago(1);
      await logIt({ userId: member }, "call", early, { attendees: [ana], outcome: "connected" });
      const r = await logIt({ userId: member }, "call", late, { attendees: [ana], outcome: "left_voicemail" });
      expect(new Date((await lastContacted())["Ana Lee"]!).toISOString()).toBe(late);
      await expect(q({ userId: other }, "select public.update_interaction($1, '{\"notes\": \"x\"}'::jsonb)", [r.id])).rejects.toThrow(/Only whoever logged it/);
      await expect(q({ userId: other }, "select public.delete_interaction($1)", [r.id])).rejects.toThrow(/Only whoever logged it/);
      // Moved: Ben attends instead of Ana, and it happened earlier.
      const moved = ago(24);
      await q({ userId: admin }, "select public.update_interaction($1, $2::jsonb)", [r.id, JSON.stringify({ at: moved, attendees: [ben], outcome: "connected", duration_min: 5 })]);
      const a = await one<{ title: string; contact_id: string; details: Record<string, unknown>; edited: boolean }>(svc, "select title, contact_id, details, edited_at is not null as edited from public.activities where id = $1", [r.id]);
      expect(a).toEqual({ title: "Call with Ben Ode: connected", contact_id: ben, details: { outcome: "connected", duration_min: 5, attendees: [ben] }, edited: true });
      let lc = await lastContacted();
      expect(new Date(lc["Ana Lee"]!).toISOString()).toBe(early);
      expect(new Date(lc["Ben Ode"]!).toISOString()).toBe(moved);
      expect(new Date(lc.Acme!).toISOString()).toBe(moved);
      // Deleted by its author: back to what's left.
      await q({ userId: member }, "select public.delete_interaction($1)", [r.id]);
      lc = await lastContacted();
      expect(lc["Ben Ode"]).toBeNull();
      expect(new Date(lc.Acme!).toISOString()).toBe(early);
      // Only calls and meetings, never notes or other activities.
      const note = (await one<{ id: number }>(svc, "insert into public.activities (workspace_id, contact_id, kind, title, actor_id) values ($1, $2, 'note', 'Hi', $3) returning id", [ws, ana, member])).id;
      await expect(q({ userId: member }, "select public.delete_interaction($1)", [note])).rejects.toThrow(/Not found/);
    });
  });
});
