// The assistant (migration 20261219100000): its AI feature's price, history
// kept to its person (nobody else on the team can read, change or clear it),
// and the audit line "by <person> via assistant" for each action.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { AI_FEATURES } from "../apps/web/src/lib/ai-features";

let db: PGlite;
let owner: string;
let member: string;
let stranger: string;
let ws: string;

const one = async <T>(tx: Transaction, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows[0];

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@clinic.example");
  member = await createUser(db, "member@clinic.example");
  stranger = await createUser(db, "stranger@other.example");
  ws = await as(db, { userId: owner }, async (tx) => (await one<{ id: string }>(tx, "select public.create_workspace('Clinic', 'clinic') as id"))!.id);
  await joinTeam(db, member, "member");
});

async function conversation(userId: string, title: string) {
  return as(db, { userId }, async (tx) => {
    const c = (await one<{ id: string }>(tx, "insert into public.assistant_conversations (workspace_id, title) values ($1, $2) returning id", [ws, title]))!.id;
    await tx.query("insert into public.assistant_messages (conversation_id, kind, body) values ($1, 'user', $2)", [c, JSON.stringify({ text: `${title}: find dentists` })]);
    return c;
  });
}

describe("assistant", () => {
  it("prices a chat step at 1 credit, as AI_FEATURES says", async () => {
    const r = await db.query<{ c: number }>("select public.ai_feature_cost('assistant_chat') as c");
    expect(r.rows[0]!.c).toBe(AI_FEATURES.assistant_chat.credits);
    // Other features are kept.
    const o = await db.query<{ c: number }>("select public.ai_feature_cost('opportunity_explain') as c, public.ai_feature_cost('advisor_ask') as a");
    expect(o.rows[0]).toMatchObject({ c: 1 });
  });

  it("keeps each person's history to them: others on the team can't read, change or clear it", async () => {
    const mine = await conversation(owner, "Owner's chat");
    const theirs = await conversation(member, "Member's chat");
    const seen = (userId: string) => as(db, { userId }, async (tx) => (await tx.query<{ title: string }>("select title from public.assistant_conversations order by title")).rows.map((r) => r.title));
    expect(await seen(owner)).toEqual(["Owner's chat"]);
    expect(await seen(member)).toEqual(["Member's chat"]);
    expect(await seen(stranger)).toEqual([]);
    const messages = await as(db, { userId: member }, async (tx) => (await tx.query("select id from public.assistant_messages where conversation_id = $1", [mine])).rows.length);
    expect(messages).toBe(0);
    // Writing into someone else's conversation, or as someone else, is refused.
    await expect(as(db, { userId: member }, (tx) => tx.query("insert into public.assistant_messages (conversation_id, kind, body) values ($1, 'user', '{}')", [mine]))).rejects.toThrow();
    await expect(as(db, { userId: member }, (tx) => tx.query("insert into public.assistant_conversations (user_id, workspace_id) values ($1, $2)", [owner, ws]))).rejects.toThrow();
    // Updates and deletes of others' rows touch nothing.
    const upd = await as(db, { userId: member }, async (tx) => (await tx.query("update public.assistant_conversations set title = 'x' where id = $1", [mine])).affectedRows);
    expect(upd).toBe(0);
    // Clearing clears only one's own.
    const cleared = await as(db, { userId: member }, async (tx) => (await one<{ n: number }>(tx, "select public.assistant_clear_history() as n"))!.n);
    expect(cleared).toBe(1);
    expect(await seen(member)).toEqual([]);
    expect(await seen(owner)).toEqual(["Owner's chat"]);
    const left = await db.query<{ n: number }>("select count(*)::int as n from public.assistant_messages where conversation_id = $1", [theirs]);
    expect(left.rows[0]!.n).toBe(0);
  });

  it("refuses a conversation in a workspace the person isn't in", async () => {
    await expect(as(db, { userId: stranger }, (tx) => tx.query("insert into public.assistant_conversations (workspace_id) values ($1)", [ws]))).rejects.toThrow();
  });

  it("writes each action to the audit log as the person, via the assistant", async () => {
    await as(db, { userId: member }, (tx) => tx.query("select public.assistant_record_action($1, 'add_to_list', 'Added 3 companies to \"Austin dentists\".', $2)", [ws, JSON.stringify({ input: { list_name: "Austin dentists" } })]));
    const r = await db.query<{ actor_id: string; action: string; target_type: string; details: { via: string; summary: string } }>("select actor_id, action, target_type, details from public.audit_log where action like 'assistant.%' order by id desc limit 1");
    expect(r.rows[0]).toMatchObject({ actor_id: member, action: "assistant.add_to_list", target_type: "assistant" });
    expect(r.rows[0]!.details.via).toBe("assistant");
    expect(r.rows[0]!.details.summary).toContain("Austin dentists");
    await expect(as(db, { userId: stranger }, (tx) => tx.query("select public.assistant_record_action($1, 'enrich', 'x')", [ws]))).rejects.toThrow(/Not a member/);
    await expect(as(db, { userId: member }, (tx) => tx.query("select public.assistant_record_action($1, 'Drop Table', 'x')", [ws]))).rejects.toThrow(/Unknown assistant tool/);
  });
});
