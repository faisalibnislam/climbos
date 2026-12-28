// Audit requests through the API and MCP: what is sent on, what a key for them can see, and how a test is started. Nothing here reaches the cloud, Claude or the internet.
import { beforeEach, describe, expect, test, vi } from "vitest";

const calls: { name: string; args: Record<string, unknown> }[] = [], later: (() => unknown)[] = [];
const at = vi.hoisted(() => ({ options: {} as Record<string, unknown>, add: null as unknown, scopes: ["requests:write"], startFails: null as Error | null }));
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (f: () => unknown) => { later.push(f); } }));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, env: () => "https://runner.test", site: () => "https://climbos.test",
  cloud: async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "intake.options") return at.options;
    if (name === "intake.add") return at.add;
    if (name === "keys.scopes") return at.scopes;
    if (name === "models.ofTeam") return { defaults: { spendLimit: 20_000_000, visitorCount: 5, parallel: 2 }, use: { visitors: "claude-haiku-5-5", report: "claude-haiku-5-5", prepare: "claude-haiku-5-5", situations: "claude-haiku-5-5", check: "claude-haiku-5-5" }, models: false };
    if (name === "runs.create") { if (at.startFails) throw at.startFails; return { uuid: args.uuid }; }
    if (name === "projects.named") return { host: "~k3f9a2m7q1xz", name: args.project };
    if (name === "credits.balance") return { balance: 0, held: 0 };
    return [];
  },
}));
const v1 = await import("@/app/api/v1/[...path]/route"), mcp = await import("@/app/api/mcp/route"), { CloudError } = await import("./cloud"), { NEEDS } = await import("@/lib/ask-needs"), { TYPES } = await import("@/lib/test-types");
const OPTIONS = { company: "Airly", types: [], run: "checksFirst", start: "confirm", mails: "own", ask: { name: "optional", company: "no", phone: "needed" }, set: null, visitors: null, room: true };
const SHOWN = { id: "req_1", state: "checking", says: "We’re running the technical checks now.", type: "website", about: "shop.com", created_at: "", checks: null, result: null, report_url: null };
beforeEach(() => { calls.length = 0; later.length = 0; Object.assign(at, { options: { ...OPTIONS }, add: { ask: SHOWN, go: null }, scopes: ["requests:write"], startFails: null }); });
const auth = { authorization: "Bearer cos_live_x", "content-type": "application/json", accept: "application/json, text/event-stream" };
const post = async (body: object, headers: object = {}) => { const r = await v1.POST(new Request("https://climbos.test/api/v1/requests", { method: "POST", headers: { ...auth, ...headers }, body: JSON.stringify(body) }), { params: Promise.resolve({ path: ["requests"] }) }); return { status: r.status, body: (await r.json()) as Record<string, never> & { error?: { message: string } } }; };
const get = async (...path: string[]) => { const r = await v1.GET(new Request(`https://climbos.test/api/v1/${path.join("/")}`, { headers: auth }), { params: Promise.resolve({ path }) }); return { status: r.status, body: await r.json() }; };
const tool = async (method: string, params: object = {}) => ((await (await mcp.POST(new Request("https://climbos.test/api/mcp", { method: "POST", headers: auth, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }))).json()) as { result: never }).result;
const added = () => calls.find((c) => c.name === "intake.add")!.args, good = { url: "www.Shop.com/a", email: "sam@shop.com", may_test: true };

describe("handing one in", () => {
  test("a website goes on as a short, polite test with people who fit, and nothing is started here before the backend says so", async () => {
    const r = await post({ ...good, visitor_ip: "203.0.113.9" }, { "idempotency-key": "form-1" });
    expect([r.status, r.body.says]).toEqual([202, SHOWN.says]);
    expect(added()).toMatchObject({ type: "website", about: "shop.com", site: "shop.com", once: "form-1", ip: "203.0.113.9", most: 6_000_000, email: "sam@shop.com" });
    expect(JSON.parse(String(added().input))).toMatchObject({ polite: true, quick: true, mode: "motivation", set: "built-in", spendLimit: 6 });
    expect(later).toEqual([]);
  });
  test("a full test when the team chose one, with its own people", async () => {
    at.options = { ...OPTIONS, run: "full", set: "us-shoppers", visitors: 6 };
    await post(good);
    const input = JSON.parse(String(added().input));
    expect(input).toMatchObject({ count: 6, set: "us-shoppers", spendLimit: 20 });
    expect(input).not.toHaveProperty("quick");
  });
  test("an email needs no website, and is read by people who get such emails", async () => {
    await post({ email: "sam@shop.com", may_test: true, subject: { type: "coldEmail", title: "Hello", text: "Hi", fields: { fromAddress: "sam@shop.com" } } });
    expect(added()).toMatchObject({ type: "coldEmail", about: "Hello" });
    expect(added().site).toBeUndefined();
    expect(JSON.parse(String(added().input))).toMatchObject({ project: "Airly audits", set: "us-small-business", subject: { type: "coldEmail" } });
  });
  test("says plainly what is missing, in words for the visitor", async () => {
    for (const [body, why] of [[{ ...good, may_test: false }, "Ask the person to say that this is theirs, or that they may have it tested."], [{ ...good, url: "" }, "Ask the person for their website’s address."], [{ ...good, url: "http://192.168.1.4" }, "That address isn’t open to the internet."], [{ ...good, type: "deck" }, "Send subject with what the deck audit needs, as the options say."]] as const) expect((await post(body)).body.error!.message).toBe(why);
    expect(calls.some((c) => c.name === "intake.add")).toBe(false);
  });
});
describe("starting it", () => {
  const go = { pass: "cos_rq_abc", input: JSON.stringify({ url: "https://shop.com", polite: true, quick: true, mode: "motivation", set: "built-in", spendLimit: 6 }) };
  test("happens after the answer, with the request's own pass and never the key", async () => {
    at.add = { ask: SHOWN, go };
    await post(good);
    expect(later).toHaveLength(1);
    expect(calls.some((c) => c.name === "runs.create")).toBe(false);
    await later[0]!();
    const made = calls.find((c) => c.name === "runs.create")!.args;
    expect(made).toMatchObject({ token: go.pass, host: "shop.com", source: "api" });
    expect(calls.at(-1)).toEqual({ name: "intake.started", args: { pass: go.pass, uuid: made.uuid } });
  });
  test("one that can't start says why, so the team sees it", async () => {
    at.add = { ask: SHOWN, go }; at.startFails = new CloudError("credit", "This team has no credit left.");
    await post(good); await later[0]!();
    expect(calls.at(-1)).toEqual({ name: "intake.broken", args: { pass: go.pass, why: "This team has no credit left." } });
  });
});
describe("what is on offer", () => {
  test("every type that can be asked for says what it needs, and only those the team offers are listed", async () => {
    const all = (await get("requests", "options")).body as { offers: { type: string; needs: string }[]; ask_the_person_for: object };
    expect(all.offers.map((o) => o.type)).toEqual(Object.keys(NEEDS));
    for (const o of all.offers) { expect(o.needs, o.type).toBeTruthy(); expect(TYPES.some((t) => t.id === o.type), o.type).toBe(true); }
    expect(all.ask_the_person_for).toMatchObject({ email: "needed", name: "optional", phone: "needed" });
    expect(all.ask_the_person_for).not.toHaveProperty("company");
    at.options = { ...OPTIONS, types: ["website"] };
    expect(((await get("requests", "options")).body as { offers: unknown[] }).offers).toHaveLength(1);
  });
});
test("the options say who writes to people and when an audit starts, as the team set it, also for an AI chat", async () => {
  for (const [mails, start] of [["own", "confirm"], ["climbos", "once"], ["own", "approve"]] as const) {
    at.options = { ...OPTIONS, mails, start };
    expect((await get("requests", "options")).body).toMatchObject({ mails, start, what_happens: expect.stringMatching(/^(They get an email|It starts right away|Someone at the company)/) });
    const said = (await tool("tools/call", { name: "audit_options", arguments: {} }) as { content: { text: string }[] }).content[0]!.text;
    expect(said).toContain(mails); expect(said).toContain(start);
  }
});
describe("an AI chat over MCP", () => {
  test("sees three tools with a connection's key, and none of the team's", async () => {
    expect((await tool("tools/list") as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual(["audit_options", "request_audit", "get_audit"]);
    at.scopes = ["runs:read", "runs:write"];
    const names = (await tool("tools/list") as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(names).toContain("start_test");
    expect(names).not.toContain("request_audit");
  });
  test("asks for one the same way, once for each conversation", async () => {
    await tool("tools/call", { name: "request_audit", arguments: { ...good, once: "chat-7" } });
    expect(added()).toMatchObject({ about: "shop.com", once: "chat-7" });
  });
  test("goes through the MCP door", async () => { await tool("tools/list"); expect(calls.find((c) => c.name === "keys.touch")!.args).toMatchObject({ via: "mcp" }); });
});
