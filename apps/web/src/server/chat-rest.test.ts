// The rest of climbOS's AI work, done by a chat app on the person's own plan: who fits a test, a report in another language, and "Fix and test again". Nothing here reaches Anthropic or a real chat app, and nothing is charged.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { builtIn, type Run, type Setup } from "@climbos/engine";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const example = (raw as Any).run as Run, finding = { ...example.analysis!.findings[0]!, id: "F1", part: "subject" as const };
const emails = (visitorModel: string): Run => ({ ...example, status: "finished", analysis: { ...example.analysis!, findings: [finding] }, setup: { ...example.setup, visitorModel, reportModel: visitorModel, signedIn: false, spendLimit: 1, subject: { type: "newsletter", title: "Newsletter #12", text: "Three new jackets arrived this week. Come and see them.", files: [], fields: { fromName: "Shop", fromAddress: "hi@shop.example", preview: "Hello again", seed: "0a1b2c3d" } } } });
const db = { run: emails("claude-opus-5-5"), jobs: new Map<string, Any>(), kept: new Map<string, string>(), hint: { about: "", body: null as string | null, mark: null as string | null, tested: {} as Record<string, unknown> }, made: [] as Any[], sets: [] as Any[], asked: [] as string[], role: "member" };
const use = Object.fromEntries(["people", "visitors", "report", "prepare", "situations", "check", "questions", "translate"].map((k) => [k, "claude-opus-5-6"]));
const fake: Record<string, (a: Any) => unknown> = {
  "teams.get": () => ({ role: db.role, pays: "credit", defaults: { spendLimit: 20_000_000, visitorCount: 5, parallel: 2 }, use }), "models.ofTeam": () => ({ team: "team1", use }),
  "runs.get": () => ({ uuid: "r1", status: "finished", host: "shop.example", limit: 1_000_000, place: "cloud", body: JSON.stringify({ ...db.run, visits: [] }), visits: db.run.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) }),
  "runs.sets": () => db.sets, "runs.saveSet": (a) => { db.sets.push(a); return null; }, "shares.brand": () => null, "runs.previous": () => null, "panels.previous": () => null,
  "afterwards.text": (a) => db.kept.get(a.key) ?? null, "afterwards.keep": (a) => { db.kept.set(a.key, a.body); return null; },
  "hints.get": () => db.hint, "hints.keep": (a) => { for (const k of ["about", "body", "mark"] as const) if (a[k] !== undefined) (db.hint as Any)[k] = a[k]; return null; },
  "runs.create": (a) => { db.made.push(a); return { uuid: a.uuid, pair: a.uuid, status: "queued" }; },
  "localMcp.create": (a) => { const uuid = crypto.randomUUID(); db.jobs.set(uuid, { ...a, uuid, status: "waiting", answers: "{}", question: null, result: null, step: 0 }); return uuid; },
  "localMcp.save": (a) => { const j = db.jobs.get(a.uuid)!; Object.assign(j, { answers: a.answers, step: a.step, question: a.result || a.error ? null : a.question, result: a.result ?? null, error: a.error ?? null, status: a.result ? "done" : a.error ? "failed" : j.status }); return { ...j }; },
  "localMcp.hold": (a) => { const j = db.jobs.get(a.uuid)!; return { question: j.question, answers: j.answers, input: j.input }; }, "localMcp.get": (a) => db.jobs.get(a.uuid),
  "localMcp.next": () => { const j = [...db.jobs.values()].find((x) => x.question); return j ? { job: { ...j } } : { none: true }; },
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: () => "http://runner.invalid", site: () => "https://climbos.test", cloud: async (fn: string, args: Any) => { db.asked.push(fn); if (!fake[fn]) throw new CloudError("server", `${fn} isn't asked`); return structuredClone(await fake[fn](args)); } }; });
vi.mock("./ad-start", async (original) => ({ ...(await original<object>()), landingFields: async () => ({ landingTitle: "Jackets", landingText: "Warm jackets for walkers." }) }));
const { chatTool, queue } = await import("./chat-jobs"), { custom } = await import("./actions");
const who = { token: "t", team: "team1" as never }, ask = { token: "t", request: new Request("https://climbos.test") } as never;

/** A chat app does all that waits. `say` gives an answer from the schema and the words of a question. */
async function chat(say: (schema: Any, text: string, n: number) => unknown) {
  const texts: string[] = [];
  let r = await chatTool(who, "Claude Desktop", "next_job", {});
  while (/^JOB .* Question/.test(r.text) && texts.length < 60) {
    texts.push(r.text);
    const [, job] = /JOB ([0-9a-f-]{36})/.exec(r.text)!, question = Number(/Question (\d+)/.exec(r.text)![1]);
    r = await chatTool(who, "Claude Desktop", "submit_job", { job, question, answer: say(JSON.parse(/follows this schema exactly:\n(.+)$/m.exec(r.text)![1]!) as Any, r.text, texts.length) });
  }
  return { texts, last: r };
}
let fetched: string[] = [];
beforeEach(() => { Object.assign(db, { run: emails("claude-opus-5-5"), hint: { about: "", body: null, mark: null, tested: {} }, made: [], sets: [], asked: [], role: "member" }); db.jobs.clear(); db.kept.clear(); fetched = []; vi.stubGlobal("fetch", async (url: string) => { fetched.push(String(url)); throw new Error("Nothing may be asked"); }); });
afterEach(() => { vi.unstubAllGlobals(); expect(fetched).toEqual([]); expect(db.asked.filter((f) => /^credits\.|^runs\.ready/.test(f))).toEqual([]); });

describe("who fits a test", () => {
  const site = { host: "shop.example", type: "website", url: "https://shop.example/" }, says = { offers: "Jackets", picks: [{ group: "G1", why: "They walk" }], new_group: { name: "Walkers", who: "People who walk", why: "Closest" } };
  test("is asked of the chat app, and kept like an answer that was paid for", async () => {
    expect(await custom["people.suggestion"](ask, { team: who.team, ...site } as never)).toBeNull();
    const job = await queue(who, { kind: "suggest", ...site, about: "Walkers in Texas" }, "Claude Desktop");
    expect(job).toMatchObject({ kind: "suggest", label: "Suggested visitors for shop.example" });
    const { texts } = await chat(() => says);
    expect(texts).toHaveLength(1); expect(texts[0]).toContain("Warm jackets for walkers."); expect(texts[0]).toContain("Walkers in Texas");
    const result = JSON.parse(db.jobs.get(job.uuid)!.result) as Any;
    expect(result).toMatchObject({ offers: "Jackets", picks: [{ id: builtIn[0]!.id, why: "They walk" }], fresh: { name: "Walkers" }, about: "Walkers in Texas" });
    // The next to look has it at once, whoever they ask.
    expect(await custom["people.suggestion"](ask, { team: who.team, ...site } as never)).toMatchObject({ offers: "Jackets" });
  });
  test("is written by the chat app too, with the group's own line", async () => {
    const job = await queue(who, { kind: "visitors", audience: "People who walk", count: 1, name: "Walkers", about: "People who walk" }, "Claude Desktop");
    const least = (s: Any): unknown => (s.enum ? s.enum[0] : s.type === "object" ? Object.fromEntries(Object.entries(s.properties as Any).map(([k, v]) => [k, least(v)])) : s.type === "array" ? Array.from({ length: s.minItems ?? 1 }, () => least(s.items)) : s.type === "integer" || s.type === "number" ? s.minimum ?? 40 : s.type === "boolean" ? true : "Fine");
    await chat(least);
    expect(db.jobs.get(job.uuid)!.error ?? null).toBeNull(); expect(db.sets).toEqual([expect.objectContaining({ id: job.uuid, name: "Walkers", about: "People who walk" })]);
  });
});

describe("a report in another language", () => {
  test("is translated piece by piece, and is there when the last piece is", async () => {
    const free = await custom["report.translate"](ask, { team: who.team, uuid: "r1", language: "es", go: false }); expect(free).toMatchObject({ ready: false });
    const job = await queue(who, { kind: "translate", uuid: "r1", language: "es" }, "Claude Desktop"); expect(job.label).toBe("Translated a report into Spanish"); expect(job.steps).toBeGreaterThan(1);
    const { texts } = await chat((_, text) => ({ items: (JSON.parse(/\n(\[".*"\])\n/s.exec(text)![1]!) as string[]).map((t) => `ES ${t}`) }));
    expect(texts).toHaveLength(job.steps);
    expect(Object.values(JSON.parse(db.kept.get("language:es")!) as object).every((t) => String(t).startsWith("ES "))).toBe(true);
    expect(await custom["report.translate"](ask, { team: who.team, uuid: "r1", language: "es", go: false })).toEqual({ ready: true, cost: 0 });
    await expect(queue(who, { kind: "translate", uuid: "r1", language: "es" }, "Claude Desktop")).rejects.toThrow("The report is ready in this language already.");
  });
});

describe("Fix and test again", () => {
  const two = { first: { subject: "Spring jackets are in", preview: "Three new jackets", why: "Says what is inside." }, second: { subject: "Jackets for the hills", preview: "", why: "Says who they are for." } };
  const asks = { team: who.team, uuid: "r1", finding: "F1" };
  test("has its options written by the chat app, and shows them without a price", async () => {
    const job = await queue(who, { kind: "rewrite", what: "subject", uuid: "r1", finding: "F1" }, "Claude Desktop"); expect(job.label).toBe("Wrote subject lines");
    const { texts } = await chat(() => two); expect(texts[0]).toContain("Newsletter #12");
    const got = await custom["tests.subjectOptions"](ask, { ...asks, job: job.uuid } as never);
    expect(got).toMatchObject({ original: { subject: "Newsletter #12" }, options: [{ subject: "Spring jackets are in" }, { subject: "Jackets for the hills" }], kept: true, more: 0 });
    // Others than these know what was written before.
    await queue(who, { kind: "rewrite", what: "subject", uuid: "r1", finding: "F1", before: got.options }, "Claude Desktop");
    expect((await chat(() => ({ first: { ...two.first, subject: "Warm coats" }, second: { ...two.second, subject: "Coats again" } }))).texts[0]).toContain("take other approaches than these");
  });
  test("keeps another finding's options, and those of a job that isn't done, out", async () => {
    const job = await queue(who, { kind: "rewrite", what: "subject", uuid: "r1", finding: "F1" }, "Claude Desktop");
    await expect(custom["tests.subjectOptions"](ask, { ...asks, job: job.uuid } as never)).rejects.toThrow("hasn’t finished writing");
    await chat(() => two);
    await expect(custom["tests.adOptions"](ask, { ...asks, job: job.uuid } as never)).rejects.toThrow();
    db.role = "viewer"; await expect(queue(who, { kind: "rewrite", what: "subject", uuid: "r1", finding: "F1" }, "Claude Desktop")).rejects.toThrow("Viewers can’t write subject lines");
  });
  test("is played by the chat app on this Mac, every version of it, whoever made the report", async () => {
    for (const made of ["claude-opus-5-5", "chat/ChatGPT"]) {
      db.run = emails(made); db.made = [];
      await custom["tests.compareSubjects"](ask, { ...asks, options: [{ subject: "Spring jackets are in", preview: "" }], chat: "Claude Desktop", macEmails: true, macScreenReader: true } as never);
      const [a] = db.made; expect(a).toMatchObject({ place: "mac", source: "chat", chat: "Claude Desktop", other: { relation: "versions" } });
      for (const body of [a!.body, a!.other.body]) { const { setup } = JSON.parse(body) as { setup: Setup }; expect([setup.visitorModel, setup.reportModel, setup.prepareModel, setup.checkModel ?? "chat/Claude Desktop", setup.parallelVisitors]).toEqual([...Array(4).fill("chat/Claude Desktop"), 1]); }
    }
    await expect(custom["tests.compareSubjects"](ask, { ...asks, options: [{ subject: "Spring jackets are in", preview: "" }], chat: "Claude Desktop" } as never)).rejects.toThrow("This Mac can’t play email tests yet.");
  });
  test("goes to the servers on credits as before when no chat app is chosen", async () => {
    db.run = emails("chat/ChatGPT"); await expect(custom["tests.compareSubjects"](ask, { ...asks, options: [{ subject: "Spring jackets are in", preview: "" }] } as never)).rejects.toThrow("Choose");
    await custom["tests.compareSubjects"](ask, { ...asks, options: [{ subject: "Spring jackets are in", preview: "" }], credit: true } as never);
    expect(db.made[0]).toMatchObject({ place: "cloud", source: "web" }); expect(JSON.parse(db.made[0]!.body).setup.visitorModel).toBe("claude-opus-5-6");
  });
});
