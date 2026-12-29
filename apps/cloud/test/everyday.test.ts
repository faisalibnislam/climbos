// The types for jobs and everyday life in the cloud: which runner and which Mac may play one, what files it takes, and what a report of one is compared with.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { b64url, totpAt } from "../convex/lib";
import { DOLLAR } from "../convex/money";
import { EVERYDAY_TYPES } from "@climbos/engine";
import { EVERYDAY, macNeeds, macTooOld } from "../convex/reads";
import { earlierOf, siteGrades } from "../convex/same";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(Date.UTC(2027, 0, 11, 9));
  vi.stubEnv("CLIMBOS_COMING", "1");
  Object.assign(process.env, { MAIL: "off", SEAL_KEY: b64url(new Uint8Array(32).fill(7)), STAFF_EMAILS: "boss@climbos.test", SITE_URL: "https://climbos.test" });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
const start = () => convexTest(schema, modules);
type T = ReturnType<typeof start>;
type Who = { token: string; team: Id<"teams"> };
const message = async (reply: Promise<unknown>) => reply.then(() => "ok", (e: { data?: unknown }) => { const d = e.data; return ((typeof d === "string" ? JSON.parse(d) : d) as { message?: string } | undefined)?.message ?? String(e); });
const OLD = ["website", "page", "newsletter", "coldEmail", "searchAd", "socialAd", "panel", "sequence", "translated", "polite"], NEW = [...OLD, "application", "cv", "portfolio", "message", "fundraiser", "invitation"];
const claim = (t: T, kinds: string[]) => t.mutation(i.runs.claim, { kinds });
async function ready(t: T, kinds = NEW): Promise<Who> {
  const email = "ann@x.test";
  await t.run(async (c) => { await c.db.insert("users", { email, name: "", staff: false, recovery: [], createdAt: Date.now() }); });
  await t.mutation(i.auth.start, { email, ip: email });
  const mail = await t.run(async (c) => (await c.db.query("outbox").collect()).filter((m) => m.to === email && /^\d{6}/.test(m.subject)).at(-1)!);
  const r = await t.action(i.auth.choose, { email, code: mail.subject.slice(0, 6), password: "three plain copper spoons", ip: email, client: "web", device: "Test" });
  if (!r.ok) throw new Error(r.message);
  const { secret } = await t.mutation(i.auth.beginTotp, { token: r.token });
  await t.mutation(i.auth.confirmTotp, { token: r.token, code: await totpAt(secret, Math.floor(Date.now() / 30_000)), name: "Ann Lee" });
  const { createTeam } = await import("../convex/teams"), { post } = await import("../convex/credits");
  await t.run(async (c) => { const u = (await c.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())!; if (!u.lastTeam) await c.db.patch(u._id, { lastTeam: await createTeam(c, u._id, "Ann’s team") }); });
  const team = (await t.query(i.auth.me, { token: r.token })).team as Id<"teams">;
  await t.run(async (c) => { await post(c, { team, ref: "t:1", kind: "grant", amount: 500 * DOLLAR, note: "test" }); });
  await claim(t, kinds);
  return { token: r.token, team };
}
const create = (t: T, who: Who, body: string, extra: Record<string, unknown> = {}) => t.mutation(i.runs.create, { ...who, uuid: crypto.randomUUID(), body, host: "larkmoor.example", visitors: 10, limit: 30 * DOLLAR, date: Date.now(), source: "web", place: "cloud", ...extra } as never);
const NOT_YET = "climbOS servers can’t play this type of test yet, so nothing was started or charged.";

const subject = (type: string, more: object = {}) => JSON.stringify({ status: "running", setup: { url: "https://scene.climbos.invalid/", mode: "motivation", subject: { type, title: "Mine", files: [], fields: {}, ...more } } });
const site = (siteAs?: string) => JSON.stringify({ status: "running", setup: { url: "https://larkmoor.example/", mode: "motivation", ...(siteAs ? { siteAs } : {}) } });
const file = async (t: T, who: Who, mime: string, name: string) => ({ name, mime, size: 200, asset: await t.mutation(i.assets.add, { ...who, file: await t.run(async (c) => await c.storage.store(new Blob(["x".repeat(200)], { type: mime }))), name, mime, size: 200 }) });

describe("who plays one", () => {
  test("only a runner that says so, by its type or by what the website is", async () => {
    for (const [body, kind] of [[subject("cv"), "cv"], [subject("application"), "application"], [subject("message"), "message"], [subject("invitation"), "invitation"], [subject("fundraiser"), "fundraiser"], [site("portfolio"), "portfolio"], [site("fundraiser"), "fundraiser"]] as const) {
      const t = start(), run = await create(t, await ready(t), body);
      expect([kind, await claim(t, OLD)]).toEqual([kind, null]);
      expect([kind, (await claim(t, NEW))?.uuid]).toEqual([kind, run.uuid]);
    }
  });
  test("while no runner says it can, nothing is started or charged", async () => {
    const t = start(), ann = await ready(t, OLD);
    for (const b of [subject("cv"), site("portfolio")]) expect(await message(create(t, ann, b))).toBe(NOT_YET);
    // A speech needs no browser, so an action here plays it, once its text is there.
    expect(await message(create(t, ann, subject("speech")))).toBe("A test of writing takes one text.");
  });
  test("no Mac that hasn't said so, also of a speech, which one that plays films would take", () => {
    for (const s of ["application", "cv", "message", "speech", "fundraiser", "invitation"]) expect([s, macNeeds({ subject: s })]).toEqual([s, "everyday"]);
    expect(macNeeds({ siteAs: "portfolio" })).toBe("everyday");
    expect(macTooOld({ subject: "speech" }, ["reads", "battle"])).toBe("This test needs a newer climbOS for Mac. Update climbOS on this Mac, then play it here.");
    expect(macTooOld({ subject: "speech" }, ["reads", "battle", "everyday"])).toBeNull();
    expect([macNeeds({ subject: "story" }), macNeeds({ subject: "coldEmail" }), macNeeds({})]).toEqual(["reads", null, null]);
  });
});
test("a CV takes one file, which may be a Word file, and no other of these does", async () => {
  const t = start(), ann = await ready(t), docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document", a = await file(t, ann, docx, "a.docx"), b = await file(t, ann, "application/pdf", "b.pdf");
  expect(await message(create(t, ann, subject("cv", { files: [a, b] })))).toBe("A document test takes one file.");
  expect(await message(create(t, ann, subject("cv", { files: [a] })))).toBe("ok");
  expect(await message(create(t, ann, subject("fundraiser", { files: [a] })))).toMatch(/PowerPoint or Word file/);
});
test("a card shows its own pictures, and an invitation by email none of its own", async () => {
  const t = start(), ann = await ready(t), a = await file(t, ann, "image/png", "card.png");
  expect(await message(create(t, ann, subject("invitation", { files: [a], fields: { form: "card" } })))).toBe("ok");
  expect(await message(create(t, ann, subject("invitation", { files: [a] })))).toBe("This kind of test can’t show an uploaded picture.");
});
describe("what a report is compared with", () => {
  const run = (uuid: string, date: number, siteAs?: string) => ({ uuid, host: "ann.example", status: "finished", date, score: 70, scale: 3, ...(siteAs ? { siteAs } : {}) });
  test("a portfolio with a portfolio, and never with a plain test of the same website", () => {
    const list = [run("c", 3), run("b", 2, "portfolio"), run("a", 1)];
    expect(earlierOf(run("d", 4, "portfolio"), list)?.uuid).toBe("b");
    expect(earlierOf(run("e", 5), list)?.uuid).toBe("c");
  });
  test("a website's grade comes from its plain tests, and from the others only while there is nothing else", () => {
    expect(siteGrades([run("b", 2, "portfolio"), run("a", 1)]).map((r) => r.uuid)).toEqual(["a"]);
    expect(siteGrades([run("b", 2, "portfolio")]).map((r) => r.uuid)).toEqual(["b"]);
  });
});
test("the lists here are the engine's own", () => { expect(EVERYDAY).toEqual([...EVERYDAY_TYPES]); });
