// The types for jobs and everyday life, started by a program, a chat app, the assistant and the form: what is asked for, where each belongs, and who reads it. Nothing here reaches the cloud, Google or Claude.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { builtIn, type Setup } from "@climbos/engine";

// The types aren't open yet; this is what a developer's own computer says.
vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, cloud: vi.fn(), env: () => "https://runner.test", site: () => "https://climbos.test" }));
vi.mock("./link", async (original) => ({ ...(await original<object>()), fetchPublic: async () => ({ bytes: new TextEncoder().encode(JSON.stringify({ title: "Five dinners, one hour", author_name: "Ann Cooks" })), mime: "application/json", name: "oembed" }) }));
const { DOLLAR } = await import("@climbos/cloud/money"), { cloud, CloudError } = await import("./cloud"), { prepare } = await import("./tests"), { homed } = await import("./home"), { startInputOf } = await import("./assistant");
const v1 = await import("@/app/api/v1/[...path]/route"), mcp = await import("@/app/api/mcp/route");

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const MODEL = "claude-opus-5-6", use = { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL }, NOW = Date.UTC(2027, 0, 11, 9);
const uploads = new Map<string, { name: string; mime: string; bytes: Uint8Array }>(), calls: { name: string; args: Any }[] = [], tests = new Map<string, { setup: Any; filesGone?: number }>();
let refuses: Error | null = null, sent: Uint8Array | null = null;
beforeEach(() => {
  uploads.clear(); calls.length = 0; tests.clear(); refuses = null;
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    if (String(url) === "https://up.invalid/") { sent = new Uint8Array(await (init!.body as Blob).arrayBuffer()); return Response.json({ storageId: "s1" }); }
    return new Response(uploads.get(/^https:\/\/files\.invalid\/(.+)$/.exec(String(url))![1]!)!.bytes as BodyInit);
  });
  vi.mocked(cloud).mockImplementation((async (name: string, args: Any) => {
    calls.push({ name, args });
    if (["keys.touch", "credits.balance"].includes(name)) return { balance: 1, held: 0 };
    if (name === "keys.scopes") return ["runs:read", "runs:write"];
    if (name === "runs.sets") return [];
    if (name === "models.ofTeam") return { team: "team1", use, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 2 }, models: false };
    if (name === "models.listening") return { ready: true, links: true, model: "gemini-3.8-flash" };
    if (name === "runs.ready") return { go: true, page: null };
    if (name === "projects.names") return { names: [], last: { any: "larkfield.example", types: [] } };
    if (name === "projects.named") return { host: "larkfield.example" };
    if (name === "listen.known") return [];
    if (name === "assets.uploadUrl") return "https://up.invalid/";
    if (name === "assets.add") { const id = `kept${uploads.size}`; uploads.set(id, { name: args.name, mime: args.mime, bytes: sent! }); return id; }
    if (name === "assets.info") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, name: u.name, mime: u.mime, size: u.bytes.byteLength }] : []; });
    if (name === "assets.sources") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, mime: u.mime, url: `https://files.invalid/${id}` }] : []; });
    if (name === "works.list") return [{ uuid: "w1", type: "story", title: "Salt Road", form: "novel", words: 91200, seconds: null, until: NOW }, { uuid: "w2", type: "song", title: "", form: "vocals", words: null, seconds: 240, until: null }];
    if (name === "runs.get") { const t = tests.get(args.uuid); if (!t) throw new CloudError("not_found", "That test doesn’t exist."); return { uuid: args.uuid, subject: t.setup.subject?.type ?? null, filesGone: t.filesGone ?? null, body: JSON.stringify({ setup: t.setup }), visits: [] }; }
    if (name === "runs.create") { if (refuses) throw refuses; return { uuid: args.uuid, host: args.host, status: "queued", subject: "x", date: NOW, updatedAt: NOW, visitors: 10, done: 0, score: null, headline: null, charged: 0, limit: args.limit }; }
    throw new Error(`${name} isn't asked`);
  }) as never);
});
const request = (path: string, body?: object) => new Request(`https://climbos.test${path}`, { method: body ? "POST" : "GET", headers: { authorization: "Bearer cos_live_x", "content-type": "application/json", accept: "application/json, text/event-stream" }, ...(body ? { body: JSON.stringify(body) } : {}) });
const api = async (path: string, body?: object): Promise<{ status: number; said: Any }> => { const r = await v1[body ? "POST" : "GET"](request(`/api/v1/${path}`, body), { params: Promise.resolve({ path: path.split("/") }) }); return { status: r.status, said: await r.json() }; };
const rpc = async (method: string, params: object) => ((await (await mcp.POST(request("/api/mcp", { jsonrpc: "2.0", id: 1, method, params }))).json()) as Any).result as Any;
const tool = async (name: string, args: object = {}): Promise<Any> => { const r = await rpc("tools/call", { name, arguments: args }); return r.isError ? { refused: r.content[0].text } : JSON.parse(r.content[0].text); };
const refused = async (body: object) => { const r = await api("tests", body); return r.status === 400 ? r.said.error.message : r; };
const made = () => (JSON.parse(calls.find((c) => c.name === "runs.create")!.args.body) as { setup: Setup }).setup;
const MAIL = { fromAddress: "ann@example.com", fromName: "Ann Lee" }, group = (s: Setup) => builtIn.find((g) => g.people.some((p) => p.id === s.personas[0]!.id))!.id;
const ASKS: [type: string, subject: Any, set: string][] = [
  ["application", { type: "application", title: "Application for Baker", text: "Dear [Full Name], I bake.", fields: { ...MAIL, role: "Baker" } }, "hiring"],
  ["cv", { type: "cv", title: "Ann", text: "# Ann Lee\n\nBaker since 2015", fields: { role: "Baker", ad: "Pastry needed.\nNights." } }, "hiring"],
  ["message", { type: "message", text: "Can we talk tonight?", fields: { fromName: "Ann", to: "my brother" } }, "built-in"],
  ["message", { type: "message", title: "Tonight", text: "Can we talk tonight?", fields: { form: "email", inbox: "work", ...MAIL } }, "built-in"],
  ["speech", { type: "speech", text: "Dear all. Thank you for coming. I have known Tom for ten years.", fields: { line: "A wedding", fromName: "Ann", to: "Both families" } }, "built-in"],
  ["fundraiser", { type: "fundraiser", text: "A ramp for Tom. We need £3,000." }, "built-in"],
  ["invitation", { type: "invitation", title: "Ann turns forty", text: "Saturday at 3 pm.", fields: MAIL }, "built-in"],
  ["invitation", { type: "invitation", text: "Saturday at 3 pm.", fields: { form: "card" } }, "built-in"],
];
describe("each can be started", () => {
  test.each(ASKS)("%s by the API and by a chat app, with people who fit", async (type, subject, set) => {
    const r = await api("tests", { subject });
    expect([type, r.status, r.said.error?.message]).toEqual([type, 201, undefined]);
    const s = made();
    expect([s.subject!.type, s.mode, s.url, group(s)]).toEqual([type, "motivation", "https://scene.climbos.invalid/", set]);
    // A message is read on a phone, also by somebody who mostly sits at a computer.
    expect(s.devices).toBe(type === "message" && subject.fields?.form !== "email" ? "phone" : "mixed");
    calls.length = 0;
    expect(await tool("start_test", { subject })).not.toHaveProperty("refused");
    expect(made().subject!.type).toBe(type);
  });
  test("a portfolio and a fundraiser on the web are visits to that website", async () => {
    for (const [type, set] of [["portfolio", "hiring"], ["fundraiser", "built-in"]] as const) {
      calls.length = 0;
      expect((await api("tests", { project: "Job search", subject: { type, link: "annlee.example/work" } })).status).toBe(201);
      const s = made(), sent = calls.find((c) => c.name === "runs.create")!.args;
      expect([s.subject, s.siteAs, s.url, sent.host, group(s), s.polite]).toEqual([undefined, type, "https://annlee.example/work", "annlee.example", set, type === "fundraiser" ? true : undefined]);
    }
  });
  test("by the assistant", async () => {
    const start = startInputOf({ mode: "motivation", subject: { type: "cv", title: "Ann", text: "Baker", role: "Baker", job_ad: "Nights." } });
    expect(start.subject).toMatchObject({ type: "cv", fields: { role: "Baker", ad: "Nights." } });
    expect(startInputOf({ subject: { type: "speech", text: "Hi", occasion: "A wedding", for_whom: "Friends", from_name: "Ann" } }).subject!.fields).toEqual({ line: "A wedding", to: "Friends", fromName: "Ann" });
    expect(startInputOf({ subject: { type: "portfolio", link: "annlee.example" } }).subject).toMatchObject({ type: "portfolio", link: "annlee.example" });
  });
});
test("keeps what readers are told, on one line where it is one", async () => {
  await api("tests", { subject: ASKS[1]![1] });
  expect(made().subject!.fields).toMatchObject({ role: "Baker", ad: "Pastry needed.\nNights." });
  calls.length = 0;
  await api("tests", { subject: ASKS[4]![1] });
  expect(made().subject!.fields).toMatchObject({ form: "speech", line: "A wedding", fromName: "Ann", to: "Both families" });
});
test("says in a sentence what is missing or too much", async () => {
  const no = async (subject: Any, more: object = {}) => await refused({ subject, ...more });
  expect(await no({ type: "portfolio" })).toBe("Type the portfolio’s address.");
  expect(await no({ type: "portfolio", link: "a.example", text: "Hi" })).toBe("A portfolio is opened at its address. Leave out text and files.");
  expect(await no({ type: "fundraiser", link: "a.example", text: "Hi" })).toBe("Add the fundraiser’s address or its text and pictures, not both.");
  expect(await no({ type: "fundraiser" })).toBe("Add the fundraiser’s address, or its text or a picture.");
  expect(await no({ type: "message" })).toBe("Type or paste the message.");
  expect(await no({ type: "message", text: "Hi", fields: { form: "letter" } })).toBe("form: use phone or email.");
  expect(await no({ type: "message", text: "x".repeat(5001) })).toBe("The message is over 5,000 characters.");
  expect(await no({ type: "message", text: "Hi", fields: { price: "3" } })).toBe("This test can’t use price. Use form, fromName, to.");
  expect(await no({ type: "application", text: "Hi", fields: MAIL })).toBe("Add the subject line.");
  expect(await no({ type: "application", title: "Hi", text: "Hi", fields: { ...MAIL, to: "x" } })).toMatch(/can’t use to/);
  expect(await no({ type: "message", text: "Hi" }, { mode: "task", task: "Answer it" })).toBe("This type of test has no task. Leave it out.");
});
test("no Mac that hasn't said so gets one, a speech and a portfolio included", async () => {
  const start = { use, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, models: false } as never, who = { token: "t", team: "team1" as never, place: "mac" as const, macPages: true, macEmails: true, macDocs: true, macMore: true, macReads: true, macSocial: true };
  for (const subject of [...ASKS.map(([, s]) => s), { type: "portfolio", link: "annlee.example" }]) {
    const input = await homed(who, { subject } as never), why = await prepare(who, input, start).then(() => null, (e: Error) => e.message);
    expect([subject.type, why]).toEqual([subject.type, "This Mac’s climbOS app can’t play this type of test yet. Update it, or run the test on climbOS servers."]);
  }
});
