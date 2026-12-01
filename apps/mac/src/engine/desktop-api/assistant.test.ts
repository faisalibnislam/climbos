// The assistant's model steps in the engine (/__climbos/ai/assistant/*), against
// a real local database (all migrations) with a mock streaming model: a step
// streams by polling, is recorded and charged as assistant_chat, belongs to
// the person who started it, says clearly when there's no cloud AI, and the
// cloud model never sees an email or a phone number.
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MockLanguageModelV4, simulateReadableStream } from "../../../../../packages/runs/src/testing-model";
import { createDatabase, type Queryable } from "../../../../worker/src/db";
import { seal } from "../../../../worker/src/secrets";
import { LocalAuth } from "../local-supabase/auth";
import { openLocalPg, type LocalPg } from "../local-supabase/pg";
import { admitToTeam } from "../team-roles";
import { aiApi, type AiApiDeps } from "./ai";
import { resetAssistantSteps } from "./assistant";
import { CloudLimitError, type CloudBudget } from "../../../../../packages/plan/src/ai";

const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations");
const KEY = randomBytes(32);

let pg: LocalPg;
let owner: string;
let member: string;
let ws: string;
let parts: unknown[] = [];
const prompts: unknown[] = [];

const usage = { inputTokens: { total: 800, noCache: 800, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 40, text: 40, reasoning: 0 } };
const model = new MockLanguageModelV4({
  provider: "anthropic.messages",
  modelId: "claude-haiku-5-5",
  doStream: async (opts: { prompt: unknown }) => {
    prompts.push(opts.prompt);
    return { stream: simulateReadableStream({ initialDelayInMs: 5, chunkDelayInMs: 20, chunks: [{ type: "stream-start", warnings: [] }, ...parts, { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage }] as never[] }) };
  },
} as never);

const created: { provider: string; tier?: string }[] = [];
let budget: CloudBudget | null | undefined = undefined;
const deps = (): AiApiDeps => ({
  pg,
  db: createDatabase((fn) => pg.db.transaction((tx) => fn({ query: (text, params) => tx.query(text, params) } as Queryable))),
  env: () => ({ CONNECTIONS_KEY: KEY.toString("base64") }),
  createModel: (o) => (created.push({ provider: o.provider, tier: o.tier }), model),
  ...(budget !== undefined ? { budget } : {}),
});
const call = (path: string, body: unknown, sub = owner) => aiApi("POST", path, body, { role: "authenticated", claims: { sub, role: "authenticated" } }, deps());
const text = (s: string) => [{ type: "text-start", id: "t" }, ...s.split(/(?<= )/).map((delta) => ({ type: "text-delta", id: "t", delta })), { type: "text-end", id: "t" }];
const request = (t = "Who should I call first? My colleague is jane@acme.com, +1 512 555 0001.") => ({ messages: [{ role: "user", text: t }], tools: [], page: "Page: Companies", role: "member" });

async function untilDone(stepId: string, sub = owner) {
  let from = 0;
  const seen: string[] = [];
  for (let i = 0; i < 200; i++) {
    const r = (await call("/__climbos/ai/assistant/poll", { stepId, from }, sub))!.body as { text: string; length: number; done: boolean; answer?: { ok: boolean; result?: { text: string; costUsd: number }; error?: string; runId?: string } };
    if (r.text) seen.push(r.text);
    from = r.length;
    if (r.done) return { seen, answer: r.answer! };
  }
  throw new Error("never finished");
}

beforeAll(async () => {
  pg = await openLocalPg(null, MIGRATIONS);
  const auth = await LocalAuth.open(pg, join(mkdtempSync(join(tmpdir(), "desktop-assistant-")), "auth-key.json"), "climbos-local");
  owner = (await auth.ensureUser("owner@example.com", "Owner")).id;
  member = (await auth.ensureUser("member@example.com", "Member")).id;
  await admitToTeam(pg.db, owner);
  // The first person admitted is the Owner; later ones are Members.
  expect(await admitToTeam(pg.db, member)).toBe("member");
  ws = (await pg.as("authenticated", { sub: owner }, (tx) => tx.query<{ id: string }>("select public.create_workspace('Assist', 'assist') as id"))).rows[0]!.id;
  await pg.db.query("insert into public.credit_ledger (workspace_id, delta, reason, reference) values ($1, 20, 'test', 'start')", [ws]);
}, 60_000);

afterAll(async () => {
  resetAssistantSteps();
  await pg.close();
});

describe("/__climbos/ai/assistant", () => {
  it("says clearly when there's no cloud AI (no key, no platform key)", async () => {
    parts = text("hello");
    const s = await call("/__climbos/ai/assistant/step", { workspaceId: ws, request: request() });
    const { answer } = await untilDone((s!.body as { stepId: string }).stepId);
    expect(answer.ok).toBe(false);
    expect(answer.error).toMatch(/needs cloud AI.*Admin › API keys.*never by the assistant/);
  });

  it("streams a step by polling, records and charges it as assistant_chat, and never sends contact details", async () => {
    await pg.db.query("insert into public.platform_secrets (provider, label, ciphertext, last4, active) values ('anthropic', 'Test', $1, 'test', true)", [seal("sk-ant-test-key-that-is-long", KEY)]);
    parts = text("Call Acme first: they posted three jobs this week and asked for a quote.");
    const s = await call("/__climbos/ai/assistant/step", { workspaceId: ws, request: request() }, member);
    expect(s!.status).toBe(200);
    const { seen, answer } = await untilDone((s!.body as { stepId: string }).stepId, member);
    expect(answer.ok).toBe(true);
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.join("")).toBe("Call Acme first: they posted three jobs this week and asked for a quote.");
    expect(answer.result!.costUsd).toBeGreaterThan(0);
    const run = (await pg.db.query<{ feature: string; status: string; credits: number; created_by: string }>("select feature, status, credits, created_by from public.ai_runs where id = $1", [answer.runId])).rows[0];
    expect(run).toEqual({ feature: "assistant_chat", status: "succeeded", credits: 1, created_by: member });
    const sent = JSON.stringify(prompts.at(-1));
    expect(sent).not.toContain("jane@acme.com");
    expect(sent).not.toContain("555 0001");
  });

  it("uses the cheapest tier of the first provider in the team's chain", async () => {
    created.length = 0;
    parts = text("Hi.");
    const s = await call("/__climbos/ai/assistant/step", { workspaceId: ws, request: request("Hello") });
    expect((await untilDone((s!.body as { stepId: string }).stepId)).answer.ok).toBe(true);
    expect(created).toEqual([{ provider: "anthropic", tier: "rewrite" }]);
  });

  it("says plainly when the team's cloud AI limit stopped it, and who can raise it", async () => {
    budget = {
      reserve: async () => {
        throw new CloudLimitError("Cloud AI limit reached for December: $10.00 of $10.00. Raise it in Admin › Local AI models.", "total");
      },
      settle: async () => undefined,
      release: async () => undefined,
    };
    try {
      parts = text("never");
      const s = await call("/__climbos/ai/assistant/step", { workspaceId: ws, request: request("Hello again") });
      const { answer } = await untilDone((s!.body as { stepId: string }).stepId);
      expect(answer.ok).toBe(false);
      expect(answer.error).toBe(
        "Cloud AI limit reached for December: $10.00 of $10.00. The assistant uses cloud AI, so it can't answer until the limit resets or is raised. Only the team's Owner or an Admin can raise it, in Admin › Local AI models.",
      );
    } finally {
      budget = undefined;
    }
  });

  it("keeps a step to the person who started it", async () => {
    parts = text("Private answer.");
    const s = await call("/__climbos/ai/assistant/step", { workspaceId: ws, request: request("What's my pipeline?") }, owner);
    const stepId = (s!.body as { stepId: string }).stepId;
    expect((await call("/__climbos/ai/assistant/poll", { stepId, from: 0 }, member))!.status).toBe(404);
    expect((await call("/__climbos/ai/assistant/cancel", { stepId }, member))!.status).toBe(404);
    expect((await untilDone(stepId, owner)).answer.ok).toBe(true);
  });

  it("refuses bad requests and people outside the team", async () => {
    expect((await call("/__climbos/ai/assistant/step", { workspaceId: ws, request: { messages: [] } }))!.status).toBe(400);
    expect((await call("/__climbos/ai/assistant/step", { workspaceId: "nope", request: request() }))!.status).toBe(400);
    const stranger = crypto.randomUUID();
    expect((await call("/__climbos/ai/assistant/step", { workspaceId: ws, request: request() }, stranger))!.status).toBe(403);
    expect((await aiApi("GET", "/__climbos/ai/assistant/step", undefined, { role: "authenticated", claims: { sub: owner } }, deps()))!.status).toBe(405);
  });
});
