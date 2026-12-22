// What reaches the gateway and the assistant when a document test starts, with the real writer of a job post's other posts. `fetch` stands in
// for the gateway, so a call that must not be made shows. Nothing here reaches Claude, the cloud or the internet.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { personas, type Persona, type Subject } from "@climbos/engine";

vi.mock("server-only", () => ({}));
vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(), env: () => "https://runner.test", site: () => "https://climbos.test",
}));
const went = vi.hoisted(() => ({ on: [] as Record<string, unknown>[] }));
vi.mock("./assistant", async (original) => ({ ...(await original<typeof import("./assistant")>()), goOn: async (w: Record<string, unknown>) => { went.on.push(w); throw new Error("Far enough"); } }));
const { DOLLAR } = await import("@climbos/cloud/money");
const { prepare, shareOf } = await import("./tests");
const { docWritten } = await import("./doc-start");
const { custom } = await import("./actions");
const { queue } = await import("./chat-jobs");
const { cloud } = await import("./cloud");

const MODEL = "claude-haiku-5-5", TEAM = "team1" as never;
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 3, parallel: 2 }, use: { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL }, models: false } as unknown as Parameters<typeof prepare>[2];
const blind: Persona = { ...personas[0]!, id: "b1", need: "screenReader" };
const job = { url: "https://larkfield.example", subject: { type: "jobPost", title: "Baker", text: "Bake bread with us every morning. ".repeat(9), fields: { company: "Larkfield Bakery" } } } as Parameters<typeof prepare>[1];
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
const gateway = vi.fn<(url: string) => void>();
let made: string[] = [];

beforeEach(() => {
  gateway.mockReset(); went.on = []; made = [];
  vi.stubGlobal("fetch", async (url: string | URL) => { gateway(String(url)); throw new Error("Not asked in tests"); });
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    if (name === "teams.get") return start;
    if (name === "models.ofTeam") return { team: "team1", use: start.use };
    if (name === "runs.sets") return ["s1", "s2"].map((id) => ({ id, name: "Blind readers", people: JSON.stringify([blind]) }));
    if (name === "runs.ready") return { go: true, page: null };
    if (name === "runs.create" || name === "studies.create") { made.push(name); return name === "runs.create" ? { uuid: args.uuid } : { study: args.uuid, runs: [] }; }
    if (name === "localMcp.create") return "job1";
    return null;
  }) as never);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("a chat app's job post", () => {
  test("never reaches the gateway, though a model was named", async () => {
    const subject: Subject = { type: "jobPost", title: "Baker", text: job.subject!.text, files: [], fields: { company: "Larkfield Bakery", brand: "larkfield.example", seed: "0a1b2c3d" } };
    const got = await docWritten({ token: "t", team: TEAM, chat: "Claude Desktop" }, subject, { model: MODEL });
    expect([got.called, got.subject.fields.boardBy, gateway.mock.calls]).toEqual([false, "bank", []]);
    // The same start on credit does ask, so the line above can fail.
    expect((await docWritten({ token: "t", team: TEAM }, subject, { model: MODEL })).called).toBe(true);
    expect(gateway).toHaveBeenCalledWith("https://runner.test/v1/messages");
  });
  test("has its whole limit, and no model to write with", async () => {
    const chat = { token: "t", team: TEAM, place: "mac" as const, chat: "Claude Desktop", macDocs: true };
    expect(shareOf(chat, start, 20, 1, "jobPost")).toEqual({ each: 20 });
    expect(shareOf({ token: "t", team: TEAM }, start, 20, 1, "jobPost")).toMatchObject({ model: MODEL });
    expect((await prepare(chat, job, start)).setup.spendLimit).toBe(20);
    expect(gateway).not.toHaveBeenCalled();
  });
});

describe("the Mac app's word on documents and screen readers", () => {
  const both = { macDocs: true, macScreenReader: true }, ask = { token: "t" } as never;
  const NO_DOCS = /can’t play document tests yet/, NO_READER = /can’t play people who use a screen reader yet/;
  test("reaches a new test from the page", async () => {
    const go = (says: object) => failure(custom["tests.start"](ask, { ...job, team: TEAM, set: "s1", place: "mac", ...says } as never));
    expect(await go({ macScreenReader: true })).toMatch(NO_DOCS);
    expect(await go({ macDocs: true })).toMatch(NO_READER);
    expect(made).toEqual([]);
    expect(await go(both)).toBeNull();
    expect(made).toEqual(["runs.create"]);
  });
  test("and an audience test a chat app plays", async () => {
    const go = (says: object) => failure(custom["tests.startAudiences"](ask, { ...job, team: TEAM, sets: ["s1", "s2"], chat: "Claude Desktop", ...says } as never));
    expect(await go({ macScreenReader: true })).toMatch(NO_DOCS);
    expect(await go({ macDocs: true })).toMatch(NO_READER);
    expect(made).toEqual([]);
    expect(await go(both)).toBeNull();
  });
  test("and the assistant's next turn on a chat app", async () => {
    const go = async (says: object) => { await failure(queue({ token: "t", team: TEAM }, { kind: "assistant", chat: "c1", page: "/app", ...says }, "Claude Desktop")); return went.on.at(-1); };
    expect(await go(both)).toMatchObject(both);
    expect(await go({})).toMatchObject({ macDocs: false, macScreenReader: false });
  });
});

test("people this Mac can't play are refused before a link is opened", async () => {
  const mac = { token: "t", team: TEAM, place: "mac" as const, macPages: true, macEmails: true };
  for (const subject of [{ type: "page", title: "Plan", link: "https://larkfield.example/plan.pdf" }, { type: "newsletter", title: "Spring", link: "https://larkfield.example/mail", fields: { fromAddress: "a@larkfield.example" } }])
    expect(await failure(prepare(mac, { url: "https://larkfield.example", set: "s1", subject } as never, start))).toMatch(/can’t play people who use a screen reader yet/);
  expect(gateway).not.toHaveBeenCalled();
});
