// Task steps in a campaign (supabase/migrations/20261227200500_task_steps.sql, gap G24): the database checks them,
// outreach_task_step makes the task and holds the person, and marking it done (or deleting it) moves them on.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

let db: PGlite;
let owner: string;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await svc<T>(sql, params))[0]!;

const first = { subject: "Hi", body: "Hello" };
const call = { type: "task", task: "call", body: "Ask about their week.", delay_days: 2, business_days: false };
const problem = async (steps: unknown) => (await one<{ p: string | null }>("select public.outreach_steps_problem($1::jsonb) as p", [JSON.stringify(steps)])).p;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.test");
  ws = (await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id")).rows))[0]!.id;
});

async function emailedPerson(name: string) {
  const contact = (await one<{ id: string }>("insert into public.contacts (workspace_id, full_name, email, kind, linkedin_url) values ($1, $2, $3, 'business', 'https://www.linkedin.com/in/bob') returning id", [ws, name, `${name.toLowerCase()}@smile.test`])).id;
  const batch = (await one<{ id: string }>("insert into public.outreach_batches (workspace_id, name, steps, engine, settings, created_by) values ($1, 'Dentists', $2::jsonb, 'v2', '{}', $3) returning id", [ws, JSON.stringify([first, call, { body: "Following up", delay_days: 3 }]), owner])).id;
  const item = (await one<{ id: string }>("insert into public.outreach_items (workspace_id, batch_id, contact_id, email) values ($1, $2, $3, $4) returning id", [ws, batch, contact, `${name.toLowerCase()}@smile.test`])).id;
  await svc("update public.outreach_items set status = 'emailed', steps_sent = 1, next_send_at = now() where id = $1", [item]);
  return { batch, item, contact };
}

describe("task steps", () => {
  it("are checked like the editor checks them", async () => {
    expect(await problem([first, call])).toBeNull();
    expect(await problem([{ ...call, subject: "Hi" }])).toMatch(/always an email/);
    expect(await problem([first, { ...call, task: "fax" }])).toMatch(/Choose what the task is/);
    expect(await problem([first, { ...call, body: "" }])).toMatch(/what to do/);
    expect(await problem([first, { ...call, delay_days: 40 }])).toMatch(/1 to 30/);
    expect(await problem([first, { ...call, type: "sms" }])).toMatch(/not valid/);
    expect(await problem([first, { ...call, variants: [{ key: "B", body: "x" }] }])).toMatch(/no versions/);
  });

  it("make a task for the person's owner and hold the person until it's done", async () => {
    const p = await emailedPerson("Bob");
    const task = (await one<{ t: string }>("select public.outreach_task_step($1, 1) as t", [p.item])).t;
    expect(task).toBeTruthy();
    expect((await one<{ t: string | null }>("select public.outreach_task_step($1, 1) as t", [p.item])).t).toBeNull();
    const t = await one<{ title: string; assignee: string; contact_id: string; source: string; notes: string; due: boolean }>("select title, assignee, contact_id, source, notes, due_at <= now() as due from public.tasks where id = $1", [task]);
    expect(t).toMatchObject({ title: "Call Bob", assignee: owner, contact_id: p.contact, source: "outreach", due: true });
    expect(t.notes).toContain("Ask about their week.");
    expect(t.notes).toContain("LinkedIn: https://www.linkedin.com/in/bob");
    expect(await one("select task_id, next_send_at from public.outreach_items where id = $1", [p.item])).toEqual({ task_id: task, next_send_at: null });

    await svc("update public.tasks set status = 'done', done_at = now() where id = $1", [task]);
    const it = await one<{ steps_sent: number; task_id: string | null; days: number }>("select steps_sent, task_id, round(extract(epoch from next_send_at - now()) / 86400)::int as days from public.outreach_items where id = $1", [p.item]);
    expect(it).toEqual({ steps_sent: 2, task_id: null, days: 3 });
  });

  it("move the person on when the task is deleted, and leave someone who replied alone", async () => {
    const p = await emailedPerson("Cy");
    const task = (await one<{ t: string }>("select public.outreach_task_step($1, 1) as t", [p.item])).t;
    await svc("delete from public.tasks where id = $1", [task]);
    expect(await one("select steps_sent, task_id from public.outreach_items where id = $1", [p.item])).toEqual({ steps_sent: 2, task_id: null });

    const q = await emailedPerson("Di");
    const t2 = (await one<{ t: string }>("select public.outreach_task_step($1, 1) as t", [q.item])).t;
    await svc("update public.outreach_items set status = 'replied' where id = $1", [q.item]);
    await svc("update public.tasks set status = 'done', done_at = now() where id = $1", [t2]);
    expect(await one("select status, steps_sent, task_id from public.outreach_items where id = $1", [q.item])).toEqual({ status: "replied", steps_sent: 1, task_id: null });
  });

  it("aren't callable by the team directly", async () => {
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.outreach_task_step(gen_random_uuid(), 1)"))).rejects.toThrow(/permission denied/);
  });
});
