// Starting a test that belongs to a project without a website, such as "Job search". Nothing here reaches the cloud, Claude or the internet.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { webAddress } from "@climbos/engine";
import { newKey } from "@climbos/cloud/named";

vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(), env: () => "https://runner.test", site: () => "https://climbos.test",
}));
const { DOLLAR } = await import("@climbos/cloud/money");
const { startAudiences, startTest, subjectShape } = await import("./tests"), { cloud } = await import("./cloud"), { shape } = await import("./api");
const { startInputOf } = await import("./assistant"), { docChecked } = await import("./doc-start"), { socialChecked } = await import("./social-start"), { moreChecked } = await import("./more-start"), { checkedAd } = await import("./ad-start");

const KEY = "~k3f9a2m7q1xz", MODEL = "claude-haiku-5-5", who = { token: "t", team: null, source: "web" as const };
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use: { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL }, models: false } as unknown as Parameters<typeof startTest>[2];
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
const calls: { name: string; args: Record<string, unknown> }[] = [], called = (name: string) => calls.filter((c) => c.name === name);
let last: { any: string | null; types: { type: string; host: string }[] } = { any: null, types: [] };
beforeEach(() => {
  calls.length = 0; last = { any: null, types: [] };
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "projects.named") return { host: KEY, name: args.project === KEY ? "Job search" : args.project };
    if (name === "projects.names") return { names: [], last };
    if (name === "runs.create") return { uuid: args.uuid, host: args.host };
    if (name === "studies.create") return { study: args.uuid, runs: [] };
    return [];
  }) as never);
});
const email = { type: "coldEmail", title: "Applying for the designer role", text: "Hello, I would like to apply.", fields: { fromAddress: "sam@mail.com" } };
const setupOf = () => JSON.parse(called("runs.create")[0]!.args.body as string).setup;

describe("a typed test in a project that is only a name", () => {
  test("starts without a website, under the project's key, and names no brand", async () => {
    expect(await failure(startTest(who, { project: KEY, subject: email }, start))).toBeNull();
    expect(called("runs.create")[0]!.args.host).toBe(KEY);
    expect(setupOf().subject.fields.brand).toBe("");
    expect(JSON.stringify(setupOf())).not.toContain(KEY);
  });
  test("a new name makes the project", async () => {
    await startTest(who, { project: "Job search", subject: email }, start);
    expect(called("projects.named")[0]!.args.project).toBe("Job search");
    expect(called("runs.create")[0]!.args.host).toBe(KEY);
  });
  test("a website's address as the project is that website, and makes nothing", async () => {
    await startTest(who, { project: "larkfield.example", subject: email }, start);
    expect(called("projects.named")).toEqual([]);
    expect(called("runs.create")[0]!.args.host).toBe("larkfield.example");
    expect(setupOf().subject.fields.brand).toBe("larkfield.example");
  });
  test("with neither, it goes to the last project for its type, else the last one, else My tests", async () => {
    const goes = async () => { calls.length = 0; await startTest(who, { subject: email }, start); return called("runs.create")[0]!.args.host; };
    last = { any: "shop.com", types: [{ type: "coldEmail", host: KEY }] };
    expect(await goes()).toBe(KEY);
    last = { any: "shop.com", types: [{ type: "website", host: "shop.com" }] };
    expect(await goes()).toBe("shop.com");
    last = { any: null, types: [] };
    expect(await goes()).toBe(KEY);
    expect(called("projects.named")[0]!.args.project).toBe("My tests");
  });
  test("several audiences go to the same project, which is looked up once", async () => {
    await startAudiences(who, { project: "Job search", subject: email, count: 2, spendLimit: 20 }, start, ["built-in", "journalists"]);
    expect(called("projects.named")).toHaveLength(1);
    expect(called("studies.create")[0]!.args.host).toBe(KEY);
  });
  test("something wrong with the test is said before a project is made", async () => {
    expect(await failure(startTest(who, { project: "New", subject: { ...email, title: "x".repeat(201) } }, start))).not.toBeNull();
    expect(called("projects.named")).toEqual([]);
  });
});
test("a website test still needs its address, whatever the project", async () => {
  expect(await failure(startTest(who, { project: KEY }, start))).toBe("A website test needs the website’s address.");
  expect(await failure(startTest(who, {}, start))).toBe("That isn’t a web address.");
  expect(called("runs.create")).toEqual([]);
});
test("a key is never taken for an address", () => { for (let n = 0; n < 30; n++) expect(webAddress(newKey())).toBeNull(); });

describe("what an ad, a post or a banner opens", () => {
  const here = { token: "t", team: "team1" as never }, at = { url: KEY, devices: "mixed" as const };
  const ad = (finalUrl: string) => ({ type: "searchAd", title: "garden shed", fields: { headlines: "A\nB\nC", descriptions: "D\nE", finalUrl } });
  test("a search ad may open any website, and shows it as the business", () => {
    expect(checkedAd(at, ad("https://larkfield.example/sheds") as never).fields).toMatchObject({ business: "larkfield.example", brand: "larkfield.example" });
    expect(() => checkedAd({ url: "https://shop.com" }, ad("https://larkfield.example/sheds") as never)).toThrow("must be on shop.com");
  });
  test("documents and posts start", async () => {
    expect((await docChecked(here, at, subjectShape({ type: "onePager", title: "A", text: "Fresh words" })!)).subject.type).toBe("onePager");
    expect((await socialChecked(here, at, subjectShape({ type: "socialPost", title: "A", text: "Look at this", fields: { feed: "short" } })!, { mac: false })).fields.brand).toBe("");
    expect((await moreChecked(here, at, subjectShape({ type: "brandVoice", title: "", text: "=== Home ===\nHello there\n=== Shed ===\nWe sell sheds", fields: { company: "Larkfield" } })!)).type).toBe("brandVoice");
  });
});
describe("what programs and the assistant see", () => {
  const row = { uuid: "u", host: KEY, project: "Job search", status: "finished", date: 0, updatedAt: 0, visitors: 1, done: 1, score: null, headline: null, charged: 0, limit: 0, kind: "full", schedule: null, pair: null, side: 0, relation: null } as never;
  test("no website, and the project by id and name", () => {
    expect(shape(row)).toMatchObject({ website: null, project: { id: KEY, name: "Job search" } });
    expect(shape({ ...(row as object), host: "shop.com", project: null } as never)).toMatchObject({ website: "shop.com", project: { id: "shop.com", name: "shop.com" } });
  });
  test("the assistant can start one with a project, or with neither", () => {
    expect(startInputOf({ project: "Job search", subject: { type: "coldEmail" } })).toMatchObject({ project: "Job search" });
    expect(startInputOf({ subject: { type: "coldEmail" } }).project).toBeUndefined();
  });
});
