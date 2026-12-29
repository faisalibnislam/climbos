import http from "node:http";
import type { AddressInfo } from "node:net";
import { adShown, chatTools, everyVisit, newRun, personas, reportHtml, type Run, type Setup, type Visit } from "@climbos/engine";
import { afterEach, beforeAll, afterAll, expect, test, describe, vi } from "vitest";
import { estimate, send, type Cloud, type Gateway } from "../src/gateway.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { Helper, reachFor, type Play, type Says, type ToolResult } from "../src/mac.ts";
import { incoming, pdf, printer, serve } from "../src/server.ts";
import { launch } from "../src/browser.ts";
import { Windows } from "../src/windows.ts";
import { SCENE_URL } from "../src/subject.ts";
import { Kept, PLAYS, Worker } from "../src/worker.ts";
import { fakeClaude, server, site } from "./site.ts";

// Error tracking is never really started in tests; this only notes what would have been sent.
const errors = vi.hoisted(() => ({ reportError: vi.fn(), startErrors: () => false }));
vi.mock("@climbos/errors/node", () => errors);

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/** The parts of the cloud a runner sees, in memory. Money works as in apps/cloud. */
async function fakeCloud(o: { /** The ad side of an ad-to-page test, as the cloud hands it over with every claim. */ ad?: { body: string; visits: string[] }; /** The same for a later step of a campaign. */ before?: { body: string; visits: string[] }; leanings?: { area: string; useful: number; notUseful: number }[]; balance?: number; limit?: number; visitors?: number; /** People in a second group that confirms the findings. */ confirm?: number; model?: string; url: string }) {
  const everyone = personas.filter((p) => p.need === "none"), people = everyone.slice(0, o.visitors ?? 1), second = o.confirm ? everyone.slice(people.length, people.length + o.confirm) : [];
  const who = o.model ?? "claude-opus-5-5", run = newRun("0D9F2C4E-1111-4222-8333-000000000001", { url: o.url, mode: "blind", task: "", devices: "desktop", personas: people, signedIn: false, spendLimit: 5, visitorModel: who, reportModel: who, prepareModel: o.model, parallelVisitors: 2, ...(second.length ? { confirm: { personas: second } } : {}) });
  const files = await server(() => ({ type: "application/json", body: '{"storageId":"f1"}' }));
  const db = {
    body: JSON.stringify({ ...run, visits: [] }), visits: new Map<string, string>(), status: "queued", pause: null as string | null, lease: "", command: null as string | null, stage: "", score: null as number | null, done: 0, images: [] as string[], near: 0,
    balance: o.balance ?? 10_000_000, held: 0, charged: 0, limit: o.limit ?? 10_000_000, holds: new Map<string, number>(), calls: [] as string[], saves: [] as Any[], statuses: [] as string[], leases: 0, files,
    run: () => ({ ...(JSON.parse(db.body) as Run), visits: everyVisit((JSON.parse(db.body) as Run).setup, [...db.visits.values()].map((v) => JSON.parse(v) as Visit)) }),
  };
  const table: Record<string, (a: Any) => unknown> = {
    "runs.claim": () => {
      if (db.status !== "queued") return null;
      Object.assign(db, { status: "running", lease: `lease${++db.leases}` });
      const command = db.command;
      db.command = null;
      return { lease: db.lease, uuid: run.id, body: db.body, visits: [...db.visits].map(([visit, body]) => ({ visit, body })), command, previous: null, ad: o.ad ?? null, before: o.before ?? null, leanings: o.leanings ?? [] };
    },
    "runs.beat": () => { const command = db.command; db.command = null; return { command, limit: db.limit, charged: db.charged }; },
    "runs.near": () => { db.near++; },
    "runs.letGo": (a) => { Object.assign(db, { status: a.paused ? "paused" : "queued", lease: "" }); },
    "runs.save": (a) => {
      db.saves.push(a);
      if (a.body) db.body = a.body;
      if (a.status && a.status !== db.status) db.statuses.push(a.status);
      for (const k of ["status", "pause", "stage", "done", "score"] as const) if (a[k] !== undefined) (db as Any)[k] = a[k];
      for (const v of a.visits) db.visits.set(v.visit, v.body);
      return { updatedAt: 0, deleted: false };
    },
    "runs.uploadUrl": () => files.base, "runs.addImage": (a) => { db.images.push(a.name); },
    "credits.reserve": (a) => {
      const amount = Math.ceil(a.estimate * 1.5);
      if (db.balance - db.held < amount) return { ok: false, reason: "credit" };
      if (!a.pastLimit && db.charged + db.held + amount > db.limit) return { ok: false, reason: "limit" };
      db.holds.set(a.ref, amount); db.held += amount;
      return { ok: true, key: null };
    },
    "credits.settle": (a) => {
      if (!db.holds.has(a.ref)) return null;
      db.held -= db.holds.get(a.ref)!; db.holds.delete(a.ref);
      if (!a.usage) return null;
      const charged = Math.ceil((a.usage.input * 4 + a.usage.output * 20) * 1.5);
      db.balance -= charged; db.charged += charged;
      return { charged, total: db.charged };
    },
  };
  const { CloudError } = await import("@climbos/cloud/client");
  const call = (async (fn: string, a: Any) => {
    db.calls.push(fn);
    const lease = a.lease ?? a.by?.lease;
    if (lease && lease !== db.lease) throw new CloudError("lost_lease", "Another runner has this test.");
    return table[fn]!(a);
  }) as unknown as Cloud;
  return { db, call };
}

let web: Awaited<ReturnType<typeof server>>, proxy: Proxy;
const open: { close(): void }[] = [];
beforeAll(async () => { web = await server(site); proxy = await startProxy({ allowPrivate: true }); });
afterAll(async () => { await proxy.close(); web.close(); });
afterEach(() => { for (const o of open.splice(0)) o.close(); });
async function setUp(o: Partial<Parameters<typeof fakeCloud>[0]> & { claude?: Parameters<typeof fakeClaude>[0]; pauseLimit?: number; second?: number; handOver?: number } = {}) {
  const claude = await server(fakeClaude(o.claude)), { db, call } = await fakeCloud({ url: web.base, ...o });
  open.push(claude, db.files);
  const gateway: Gateway = { cloud: call, key: "good-key", baseURL: claude.base };
  const worker = () => new Worker({ cloud: call, gateway, proxy, reach: { allowPrivate: true }, atOnce: 2, parallel: 4, beat: 100, pauseLimit: o.pauseLimit, second: o.second, handOver: o.handOver });
  return { claude, db, gateway, worker };
}
// How long to wait at the most, not how fast it has to be: GitHub's machines and a busy Mac take several times as long.
const until = async (ok: () => boolean, seconds = 120) => { const end = Date.now() + seconds * 1000; while (!ok()) { if (Date.now() > end) throw new Error("Waited too long"); await new Promise((r) => setTimeout(r, 20)); } };

describe("cloud tests", () => {
  test("a second group's finished visits count in done, so the list doesn't stop short", async () => {
    const { db, worker } = await setUp({ visitors: 2, confirm: 2 }), w = worker();
    expect(await w.look()).toBe(1);
    await w.idle();
    const run = db.run();
    expect(run.status).toBe("finished");
    expect(run.confirm!.visits.filter((v) => "finished" in v.status)).toHaveLength(2);
    expect(db.done).toBe(4);
    // The numbers kept with the report are the first group's alone, and only come once there is a report.
    const last = db.saves.at(-1)!;
    expect(last).toMatchObject({ status: "finished", signals: { people: 2 }, model: run.setup.visitorModel });
    expect(Object.keys(last.signals).sort()).toEqual(["acted", "people"]);
    for (const s of db.saves) expect(["signals" in s, "model" in s]).toEqual(Array(2).fill(Boolean(s.body && (JSON.parse(s.body) as Run).analysis)));
    expect(db.saves.some((s) => s.body && !("signals" in s))).toBe(true);
    // The second group's visits stay in the run's body, out of the first group's rows.
    expect([...db.visits.keys()].sort()).toEqual(["V01", "V02"]);
  });

  describe("the second group, step by step", () => {
    /** Two of the first group, then one of the second, who waits before the third action while `hold` is set. */
    const midway = async (more: Partial<Parameters<typeof setUp>[0]> = {}) => {
      const held = { hold: true }, name = personas.filter((p) => p.need === "none")[2]!.name;
      const s = await setUp({ visitors: 2, confirm: 1, second: 0, ...more, claude: { before: (r) => { const b = JSON.parse(r.body || "{}"); return held.hold && b.tools && b.messages.length > 4 && JSON.stringify(b.system).includes(name) ? { status: 200, body: "", wait: 60_000 } : null; } } });
      const w = s.worker();
      await w.look();
      const second = () => db.run().confirm?.visits[0], { db } = s;
      await until(() => (second()?.steps.length ?? 0) > 0);
      return { ...s, w, held, second };
    };

    test("is saved in the test's body while they browse, and out of every count of the first group", async () => {
      const { db, w, worker, held, second } = await midway();
      expect(second()!.status).toEqual({ browsing: {} });
      expect([db.status, db.done, [...db.visits.keys()].sort()]).toEqual(["running", 2, ["V01", "V02"]]);
      expect(db.stage).toBe("A second group of 1 checks the findings");
      const going = db.saves.filter((s) => s.body && !("status" in s));
      expect(going.length).toBeGreaterThan(0);
      for (const s of going) expect([Object.keys(s).sort(), s.visits, s.done, (JSON.parse(s.body) as Run).status]).toEqual([["body", "by", "done", "uuid", "visits"], [], 2, "running"]);
      held.hold = false;
      await w.stop();
      expect([db.status, db.done]).toEqual(["queued", 2]);
      // A restart goes on with the second group alone.
      const next = worker();
      await next.look();
      await next.idle();
      expect([db.status, db.done, db.leases, db.run().confirm!.visits[0]!.status]).toEqual(["finished", 3, 2, { finished: {} }]);
      expect(db.saves.at(-1)).toMatchObject({ status: "finished", signals: { people: 2 } });
    }, 120_000);

    test("ends with a report when it is finished in the middle, also from a pause", async () => {
      for (const paused of [false, true]) {
        const { db, w, held } = await midway();
        if (paused) { db.command = "pause"; await until(() => db.status === "paused"); }
        held.hold = false;
        db.command = "finish";
        await w.idle();
        const run = db.run();
        expect([db.status, run.status, db.done, run.confirm!.visits[0]!.status, run.confirm!.failed]).toEqual(["finished", "finished", 2, { stopped: {} }, "The test was finished before the groups could be compared."]);
        expect(db.held).toBe(0);
      }
    });

    test("isn't sent more often than asked, as the body can be big", async () => {
      const { db, worker } = await setUp({ visitors: 1, confirm: 1, second: 60_000 }), w = worker();
      await w.look();
      await w.idle();
      expect([db.status, db.saves.filter((s) => s.body && !("status" in s)).length]).toEqual(["finished", 1]);
    });
  });

  test("plays a test from start to report", async () => {
    const { db, worker, claude } = await setUp({ visitors: 2 }), w = worker();
    expect(await w.look()).toBe(1);
    expect(await w.look()).toBe(0);
    await w.idle();
    const run = db.run();
    expect([run.status, db.status, db.done, db.statuses]).toEqual(["finished", "finished", 2, ["finished"]]);
    expect(run.visits.map((v) => v.steps.map((s) => s.act.action))).toEqual(Array(2).fill(["click", "click", "type", "click", "leave"]));
    expect(run.visits[0]!.steps.map((s) => s.nothingHappened)).toEqual([true, false, false, false, false]);
    expect(run.visits[0]!.steps[3]!.stoppedAt).toBe("Send message");
    expect(run.visits[0]!.steps[0]!.point).toEqual([80, 195]);
    expect(run.analysis!.findings.map((f) => [f.title, f.visitors])).toEqual([["Dead <button>", ["V01", "V02"]]]);
    // Its severity comes from what happened to the two visitors.
    expect(run.analysis!.findings[0]!.measured?.hit).toBe(2);
    expect(db.score).toBeGreaterThan(0);
    expect(new Set(db.images)).toEqual(new Set(["home-desktop.jpg", "home-phone.jpg", ...[1, 2].flatMap((v) => [0, 1, 2, 3, 4].map((s) => `V0${v}-0${s}.jpg`))]));
    expect(web.to("/submitted")).toEqual([]);
    // The books: 12 visitor calls, the profile and the report, at cost plus half.
    expect(claude.requests.length).toBe(15);
    expect(db.charged).toBe(15 * (1000 * 4 + 100 * 20) * 1.5);
    expect([db.held, db.balance]).toEqual([0, 10_000_000 - db.charged]);
    expect(run.spent).toBeCloseTo(db.charged / 1e6);
    // Thinking goes back exactly as it came, and the conversation only grows.
    const visits = claude.requests.map((r) => JSON.parse(r.body)).filter((b) => b.tools);
    expect(visits.every((b) => b.messages.filter((m: Any) => m.role === "assistant").every((m: Any, n: number) => m.content[0].signature === `sig${n}`))).toBe(true);
    expect(claude.requests[0]!.headers["anthropic-beta"]).toContain("server-side-fallback");
    expect((await pdf(reportHtml(run, { pdf: true }))).subarray(0, 5).toString()).toBe("%PDF-");
  });

  test("the report writer is told what the team found useful, and only when it is told", async () => {
    const withLeaning = await setUp({ visitors: 1, leanings: [{ area: "forms", useful: 7, notUseful: 1 }] });
    const a = withLeaning.worker(); await a.look(); await a.idle();
    const bodies = (s: Awaited<ReturnType<typeof setUp>>) => s.claude.requests.map((r) => r.body).filter((b) => b.includes("EARLIER PROBLEMS"));
    expect(bodies(withLeaning).length).toBe(1);
    expect(bodies(withLeaning)[0]).toContain("WHAT THIS TEAM FOUND USEFUL");
    expect(bodies(withLeaning)[0]).toContain("- forms: 7 useful, 1 not useful");
    const without = await setUp({ visitors: 1 });
    const b = without.worker(); await b.look(); await b.idle();
    expect(bodies(without)[0]).not.toContain("WHAT THIS TEAM FOUND USEFUL");
  });
  test("waits for credit, then goes on", async () => {
    const { db, worker } = await setUp({ balance: 0 }), w = worker();
    await w.look();
    await until(() => db.status === "paused");
    expect(db.pause).toBe("credit");
    db.balance = 10_000_000; db.command = "resume";
    await w.idle();
    expect(db.statuses).toEqual(["paused", "running", "finished"]);
  });

  test("stops at the limit and still writes the report", async () => {
    const { db, worker } = await setUp({ visitors: 2, claude: { before: (r) => { const b = JSON.parse(r.body || "{}"); if (b.messages?.length > 10 && limit) db2.limit = db2.charged; return null; } } }), w = worker(), db2 = db;
    let limit = true;
    await w.look();
    await until(() => db.status === "paused");
    expect(db.pause).toBe("limit");
    await until(() => db.done >= 1 || db.held === 0);
    limit = false;
    const finished = db.done;
    db.command = "finish";
    await w.idle();
    expect(db.status).toBe(finished ? "finished" : "failed");
    expect(db.held).toBe(0);
  });

  test("hands a test to the next runner", async () => {
    const { db, worker, claude } = await setUp({ visitors: 2, claude: { before: (r) => { const b = JSON.parse(r.body || "{}"); return b.tools && JSON.stringify(b.system).includes(second) && hold ? { status: 200, body: "", wait: 60_000 } : null; } } });
    let hold = true;
    const second = db.run().visits[1]!.persona.name, w = worker();
    await w.look();
    await until(() => db.done === 1);
    await w.stop();
    expect([db.status, db.held]).toEqual(["queued", 0]);
    hold = false;
    const before = claude.requests.length, next = worker();
    await next.look();
    await next.idle();
    expect([db.status, db.done, db.leases]).toEqual(["finished", 2, 2]);
    expect(claude.requests.length - before).toBe(8); // the second visitor again, and the report
  });

  test("the page an ad opens is visited only by the people who clicked, who know the ad, and a restart sends the same people", async () => {
    const everyone = personas.filter((p) => p.need === "none").slice(0, 3), scene = "https://scene.climbos.invalid";
    const subject = { type: "searchAd" as const, title: "balcony pots", files: [], fields: { headlines: "Pots for balconies\nLight and small\nMade to last\nOrder today", descriptions: "Pots that fit.\nSmall shop.", seed: "s" } };
    const ad = newRun("0D9F2C4E-1111-4222-8333-000000000009", { url: `${scene}/`, mode: "motivation", task: "", devices: "desktop", personas: everyone, signedIn: false, spendLimit: 5, visitorModel: "m", reportModel: "m", parallelVisitors: 2, subject } as Setup);
    const visits = ad.visits.map((v, i): Visit => ({ ...v, situation: `Your balcony is bare, number ${i + 1}.`, status: { finished: {} }, interview: { intent: "no" } as Visit["interview"], steps: [{ url: `${scene}${i ? "/ad/own" : "/result/1"}` }] as Visit["steps"] }));
    let hold = true;
    const last = everyone[2]!.name, { db, worker, claude } = await setUp({
      visitors: 3, confirm: 2, ad: { body: JSON.stringify({ ...ad, visits: [] }), visits: visits.map((v) => JSON.stringify(v)) },
      claude: { before: (r) => { const b = JSON.parse(r.body || "{}"); return b.tools && JSON.stringify(b.system).includes(last) && hold ? { status: 200, body: "", wait: 60_000 } : null; } },
    });
    const w = worker();
    await w.look();
    await until(() => db.done === 1);
    await w.stop();
    hold = false;
    const next = worker();
    await next.look();
    await next.idle();
    const run = db.run(), asked = claude.requests.map((r) => JSON.parse(r.body)), playing = asked.filter((b) => b.tools);
    expect([run.status, db.leases, db.done]).toEqual(["finished", 2, 2]);
    expect(run.visits.map((v) => [v.id, v.persona.id])).toEqual([["V01", everyone[1]!.id], ["V02", everyone[2]!.id]]);
    expect([...db.visits.keys()].sort()).toEqual(["V01", "V02"]);
    expect(run.confirm).toBeUndefined();
    expect(db.saves.at(-1)).toMatchObject({ done: 2, signals: { people: 2 } });
    // Nobody else came, and nobody was asked for reasons to visit.
    expect(playing.some((b) => JSON.stringify(b.system).includes(everyone[0]!.name))).toBe(false);
    expect(asked.some((b) => b.output_config?.format?.schema?.properties?.items?.items?.properties?.situation)).toBe(false);
    for (const [i, v] of run.visits.entries()) {
      const first = JSON.stringify(playing.find((b) => JSON.stringify(b.system).includes(v.persona.name))!.messages[0]);
      expect(first).toContain(`Your balcony is bare, number ${i + 2}. You typed “balcony pots” into a search engine and clicked this ad: “${adShown(ad.setup, v.persona.id, "desktop").headlines.join(" | ")}`);
    }
  });

  describe("a panel's memories", () => {
    const remember = (db: { body: string }, remembers: Record<string, string[]> = {}) => { const r = JSON.parse(db.body) as Run; r.setup.remembers = remembers; db.body = JSON.stringify(r); return r.setup.personas; };
    const kept = (db: { saves: Any[] }) => db.saves.filter((s) => "memories" in s);

    test("the last save keeps one from everyone who finished, and none from the second group; who came before is told", async () => {
      const { db, worker, claude } = await setUp({ visitors: 2, confirm: 1 }), w = worker(), people = remember(db, { [personas.filter((p) => p.need === "none")[0]!.id]: ["On 2 December 2026 you saw the website larkfield.example."] });
      await w.look();
      await w.idle();
      expect(db.status).toBe("finished");
      expect(kept(db)).toEqual([db.saves.at(-1)]);
      expect(kept(db)[0]!.memories.map((m: Any) => m.person)).toEqual(people.map((p) => p.id));
      for (const m of kept(db)[0]!.memories) expect(m.line).toMatch(/^On \d+ \w+ \d{4} you saw the website 127\.0\.0\.1\. .+ You said .+\.$/);
      // Everyone on the panel is stored as they were given.
      expect(db.run().setup.personas).toEqual(people);
      const told = claude.requests.map((r) => r.body).filter((b) => b.includes("You have taken part in this study before."));
      expect(told.length).toBeGreaterThan(0);
      expect(told.every((b) => JSON.stringify(JSON.parse(b).system).includes(people[0]!.name))).toBe(true);
    });

    test("a test without a panel sends none", async () => {
      const { db, worker } = await setUp(), w = worker();
      await w.look();
      await w.idle();
      expect([db.status, kept(db)]).toEqual(["finished", []]);
    });

    test("given to another runner and then stopped half-way, it keeps one once, from the one who finished", async () => {
      let second = "";
      const { db, worker } = await setUp({ visitors: 2, claude: { before: (r) => { const b = JSON.parse(r.body || "{}"); return b.tools && JSON.stringify(b.system).includes(second) ? { status: 200, body: "", wait: 60_000 } : null; } } });
      const people = remember(db), w = worker();
      second = people[1]!.name;
      await w.look();
      await until(() => db.done === 1);
      await w.stop();
      expect([db.status, kept(db)]).toEqual(["queued", []]);
      const next = worker();
      await next.look();
      db.command = "cancel";
      await next.idle();
      expect(db.status).toBe("interrupted");
      expect(kept(db).map((s) => [s.status, s.memories.map((m: Any) => m.person)])).toEqual([["interrupted", [people[0]!.id]]]);
    });

    test("a failed test leaves none", async () => {
      const { db, gateway, worker } = await setUp();
      remember(db);
      gateway.key = "bad-key";
      const w = worker();
      await w.look();
      await w.idle();
      expect([db.status, kept(db).flatMap((s) => s.memories)]).toEqual(["failed", []]);
    });
  });

  test("the runner tells the cloud what it plays, panels, polite visits, translated pages and battles included", async () => {
    const asked: unknown[] = [], cloud = (async (fn: string, a: unknown) => { asked.push([fn, a]); return null; }) as unknown as Cloud;
    expect(await new Worker({ cloud, proxy, atOnce: 1, parallel: 1 }).look()).toBe(0);
    expect(asked).toEqual([["runs.claim", { kinds: [...PLAYS, "panel", "polite", "translated", "battle", "copy"] }]]);
  });

  test("a machine that stops waits for the report being written, and the next one doesn't pay for it again", async () => {
    const answer = fakeClaude(), reports = () => claude.requests.filter((r) => r.body.includes('"findings":{')).length;
    // The first request with findings in its schema writes the report. It takes a while.
    const { db, worker, claude } = await setUp({ handOver: 20_000, claude: { before: (r) => (reports() === 1 && r.body.includes('"findings":{') ? { ...answer(r), wait: 1500 } : null) } }), w = worker();
    await w.look();
    await until(() => reports() === 1);
    const before = claude.requests.length;
    await w.stop();
    expect([db.status, db.held, claude.requests.length, db.run().reached]).toEqual(["queued", 0, before, "drafted"]);
    const drafted = db.run().analysis!.headline, next = worker();
    await next.look();
    await next.idle();
    expect([db.status, db.leases, db.run().analysis!.headline]).toEqual(["finished", 2, drafted]);
    // Only the second look and whatever else comes after the draft. The visitor and the writer aren't asked again.
    expect(claude.requests.slice(before).every((r) => !(JSON.parse(r.body) as Any).tools)).toBe(true);
    expect(claude.requests.length - before).toBeLessThan(3);
  });

  test("puts a long pause down", async () => {
    const { db, worker } = await setUp({ balance: 0, pauseLimit: 300 }), w = worker();
    await w.look();
    await until(() => db.calls.includes("runs.letGo"));
    expect([db.status, w.busy]).toEqual(["paused", 0]);
  });

  test("leaves a test another runner took", async () => {
    const { db, worker } = await setUp(), w = worker();
    await w.look();
    await until(() => db.stage !== "");
    db.lease = "someone else"; db.status = "running";
    await w.idle();
    expect(db.statuses).toEqual([]);
  });

  test("a test that breaks is sent to error tracking with its run", async () => {
    const { db, gateway } = await setUp(), { CloudError } = await import("@climbos/cloud/client");
    const broken = ((fn: string, a: Any) => (fn === "runs.save" ? Promise.reject(new CloudError("invalid", "That can’t be saved.")) : gateway.cloud(fn as never, a as never))) as unknown as Cloud;
    const w = new Worker({ cloud: broken, gateway: { ...gateway, cloud: broken }, proxy, reach: { allowPrivate: true }, atOnce: 2, parallel: 4, beat: 100 });
    errors.reportError.mockClear();
    expect(await w.look()).toBe(1);
    await w.idle();
    expect(errors.reportError).toHaveBeenCalledWith(expect.any(Error), { run: JSON.parse(db.body).id });
  });

  test("goes on with the report after a restart when it was finished early", async () => {
    let writing = 0, asked = 0;
    const { db, worker } = await setUp({ visitors: 3, claude: { before: (r) => {
      const b = JSON.parse(r.body || "{}");
      if (b.tools?.length) { asked++; return db.done ? { status: 200, body: "", wait: 60_000 } : null; }
      return db.done && b.output_config && ++writing === 1 ? { status: 200, body: "", wait: 60_000 } : null;
    } } });
    const w = worker();
    await w.look();
    await until(() => db.done > 0 && [...db.visits.values()].some((v) => JSON.parse(v).status.browsing));
    db.command = "finish";
    await until(() => writing > 0);
    await w.stop();
    expect([db.status, db.run().ending]).toEqual(["queued", true]);
    const before = asked, next = worker();
    await next.look();
    await next.idle();
    expect([db.status, asked - before, db.run().ending]).toEqual(["finished", 0, undefined]);
  }, 240_000);

  test("a browser that dies takes nobody with it: whoever was on it is played again", async () => {
    const { db, gateway } = await setUp({ visitors: 3 }), started: Awaited<ReturnType<typeof launch>>[] = [];
    let killed = false;
    const w = new Worker({ cloud: gateway.cloud, gateway, proxy, reach: { allowPrivate: true }, atOnce: 1, parallel: 1, beat: 100, launch: async () => { const b = await launch(proxy); started.push(b); return b; } });
    await w.look();
    // Killed while the first of them is on the page.
    const watch = setInterval(() => { if (!killed && [...db.visits.values()].some((v) => JSON.parse(v).steps.length)) { killed = true; void started[0]!.close(); } }, 5);
    await w.idle();
    clearInterval(watch);
    expect(killed).toBe(true);
    expect(started.length).toBeGreaterThan(1);
    expect([db.status, db.done]).toEqual(["finished", 3]);
  }, 240_000);

  test("keeps the newest pictures at hand, up to a size", () => {
    const kept = new Kept(100), of = (n: number) => new Uint8Array(n);
    kept.set("a", of(40)); kept.set("b", of(40)); kept.set("a", of(50)); kept.set("c", of(40));
    expect([kept.get("b"), kept.get("a")?.length, kept.get("c")?.length, kept.bytes]).toEqual([undefined, 50, 40, 90]);
    const none = new Kept(0);
    none.set("a", of(1));
    expect([none.get("a"), none.bytes]).toEqual([undefined, 0]);
  });

  test("a refused key stops every visitor at once", async () => {
    const { db, gateway, worker, claude } = await setUp({ visitors: 3 });
    gateway.key = "bad-key";
    const w = worker();
    await w.look();
    await w.idle();
    expect([db.status, db.charged, db.held, claude.requests.length]).toEqual(["failed", 0, 0, 1]);
    expect(db.run().failure).toContain("climbOS can’t reach Claude");
  });
});

describe("gateway", () => {
  const request = { model: "claude-opus-5-5", system: [], messages: [{ role: "user" as const, content: "Hello" }], tools: [], schema: { properties: { items: {} } }, effort: "low" as const, maxTokens: 1000 };
  test("charges for an answer that broke off", async () => {
    const part = 'event: x\ndata: {"type":"message_start","message":{"model":"claude-opus-5-5","usage":{"input_tokens":1000,"output_tokens":1}}}\n\nevent: x\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\nevent: x\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"123456789"}}\n\n';
    let broken = true;
    const { db, gateway } = await setUp({ claude: { before: () => { if (!broken) return null; broken = false; return { type: "text/event-stream", body: part }; } } });
    const { reader } = await send(gateway, request, { lease: "" }, null, new AbortController().signal);
    expect(reader.finished).toBe(true);
    expect(db.charged).toBe((1000 * 4 + 3 * 20) * 1.5 + (1000 * 4 + 100 * 20) * 1.5);
    expect(db.held).toBe(0);
  });
  test("asks the cloud again when it is away for a moment, and holds nothing twice", async () => {
    const { db, gateway } = await setUp(), { CloudError } = await import("@climbos/cloud/client"), real = gateway.cloud, refs: string[] = [];
    // The first is lost on its way there, the second on its way back.
    gateway.cloud = (async (fn: string, a: Any) => {
      if (fn !== "credits.reserve") return await real(fn as never, a as never);
      refs.push(a.ref);
      if (refs.length === 1) throw new CloudError("offline", "Away.");
      const held = await real(fn as never, a as never);
      if (refs.length === 2) throw new CloudError("server", "Away.");
      return held;
    }) as unknown as Cloud;
    const { reader } = await send(gateway, request, { lease: "" }, null, new AbortController().signal);
    expect([reader.finished, new Set(refs).size, db.held, db.holds.size]).toEqual([true, 3, 0, 0]);
  });
  test("a refusal isn't asked again", async () => {
    const { db, gateway } = await setUp({ balance: 0 });
    await expect(send(gateway, request, { lease: "" }, null, new AbortController().signal)).rejects.toMatchObject({ needs: "credit", busy: false });
    expect(db.calls.filter((c) => c === "credits.reserve")).toHaveLength(1);
  });
  test("an overloaded answer is tried again, and then says that Claude is busy", async () => {
    let times = 1;
    const busy = { type: "text/event-stream", body: 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n' };
    const { db, gateway, claude } = await setUp({ claude: { before: () => (times-- > 0 ? busy : null) } });
    expect((await send(gateway, request, { lease: "" }, null, new AbortController().signal)).reader.finished).toBe(true);
    expect(claude.requests).toHaveLength(2);
    times = 99;
    await expect(send(gateway, request, { lease: "" }, null, new AbortController().signal)).rejects.toMatchObject({ busy: true, stopsRun: true });
    expect(db.held).toBe(0);
  }, 30_000);
  test("prints again after its browser died", async () => {
    await pdf("<p>One</p>");
    await (await printer.get()).close();
    expect((await pdf("<p>Two</p>")).subarray(0, 4).toString()).toBe("%PDF");
  });
  test("refuses what it can't read, and more than it has room for", async () => {
    const { gateway } = await setUp(), windows = new Windows(proxy), s = await serve(gateway, null, "ours", 0, windows), base = `http://127.0.0.1:${(s.address() as Any).port}`;
    open.push(s);
    for (const body of ["{", "null", "7"]) expect((await fetch(`${base}/window`, { method: "POST", headers: { authorization: "Bearer ours" }, body })).status, body).toBe(400);
    const most = incoming.most, ask = () => fetch(`${base}/v1/messages`, { method: "POST", headers: { authorization: "Bearer t", "x-climbos-team": "team" }, body: JSON.stringify(request) });
    incoming.most = 10;
    try { expect((await ask()).status).toBe(503); } finally { incoming.most = most; }
    expect(incoming.used).toBe(0);
    expect((await ask()).status).toBe(200);
    await windows.stop();
  });
  test("holds more than calls cost", () => {
    const long = { ...request, messages: [{ role: "user" as const, content: "word ".repeat(10_000) }] };
    expect(estimate(long)).toBeGreaterThan(12_500 * 4);
    expect(estimate({ ...long, model: "claude-haiku-5-5", messages: [{ role: "user", content: "word ".repeat(100_000) }] })).toBeGreaterThan(125_000 * 0.1 * 5);
  });
  test("streams to the Mac app", async () => {
    const { db, gateway } = await setUp(), s = await serve(gateway, null, "print", 0), base = `http://127.0.0.1:${(s.address() as Any).port}`;
    open.push(s);
    const post = (headers: Record<string, string>, body: unknown) => fetch(`${base}/v1/messages`, { method: "POST", headers, body: JSON.stringify(body) }), who = { authorization: "Bearer t", "x-climbos-team": "team" };
    const answer = await post(who, request), words = await answer.text();
    expect(answer.headers.get("content-type")).toBe("text/event-stream");
    expect(words).toContain("message_stop");
    expect(words.trim().split("\n").at(-1)).toBe(`data: {"type":"climbos_charge","charged":${db.charged},"total":${db.charged}}`);
    expect((await post({}, request)).status).toBe(401);
    expect((await post(who, { ...request, schema: null })).status).toBe(400);
    expect((await post(who, { ...request, model: "gpt" })).status).toBe(503);
    db.balance = 0;
    const poor = await post(who, request);
    expect([poor.status, ((await poor.json()) as Any).error.code]).toEqual([402, "credit"]);
    const print = (secret: string) => fetch(`${base}/pdf`, { method: "POST", headers: { authorization: `Bearer ${secret}` }, body: "<h1>Hi</h1><script>document.body.remove()</script>" });
    expect((await print("wrong")).status).toBe(401);
    expect((await print("print")).headers.get("content-type")).toBe("application/pdf");
  });
});

describe("tests on a Mac", () => {
  /** climbos.app and the gateway, as the Mac helper reaches them. */
  async function mac(o: Parameters<typeof setUp>[0] & { quiet?: number } = {}) {
    const { db, gateway, claude } = await setUp(o), secrets: string[] = [];
    const site = http.createServer((req, res) => void (async () => {
      const parts: Buffer[] = []; for await (const p of req) parts.push(p as Buffer);
      secrets.push(String(req.headers.authorization ?? ""), String(req.headers.cookie ?? ""));
      const { fn, args } = JSON.parse(Buffer.concat(parts).toString()) as { fn: string; args: unknown };
      const answer = await (gateway.cloud as unknown as (f: string, a: unknown) => Promise<unknown>)(fn, args).then((value) => ({ value: value ?? null }), (e: { code: string; message: string }) => ({ error: { code: e.code, message: e.message } }));
      res.writeHead("error" in answer ? 400 : 200, { "content-type": "application/json" }).end(JSON.stringify(answer));
    })());
    await new Promise<void>((go) => site.listen(0, "127.0.0.1", go));
    const door = await serve(gateway, null, "", 0);
    open.push(site, door);
    const said: Says[] = [], helper = new Helper((s) => said.push(s), 20_000, 100, o.quiet), at = (s: http.Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    const test = (await (gateway.cloud as unknown as (f: string, a: unknown) => Promise<unknown>)("runs.claim", {})) as Play["test"];
    return { db, claude, helper, said, secrets, play: { do: "play", server: at(site), gateway: at(door), test } as Play };
  }
  test("plays a test with Claude, paid for by the test’s lease", async () => {
    const m = await mac({ visitors: 1 });
    await m.helper.tell(m.play);
    await until(() => !m.helper.busy, 60);
    expect(m.db.run().analysis!.findings).toHaveLength(1);
    expect(m.db.charged).toBe(m.claude.requests.length * (1000 * 4 + 100 * 20) * 1.5);
    expect(m.said.map((s) => s.event)).toEqual(["started", "ended"]);
    // The website is on this Mac, so climbOS hears that no other can go on with it.
    expect(m.db.near).toBe(1);
    expect(new Set(m.secrets)).toEqual(new Set([""])); // no sign-in ever reaches the helper
  }, 90_000);
  test("a Page test is named by its title in the Mac app and the chat app, never by the scene's address", async () => {
    const m = await mac({ visitors: 1 }), run = JSON.parse(m.play.test.body) as Run;
    run.setup = { ...run.setup, url: SCENE_URL, subject: { type: "page", title: "Spring flyer", text: "Come to the fair", files: [], fields: {} } };
    await m.helper.tell({ ...m.play, test: { ...m.play.test, body: JSON.stringify(run) } });
    expect(m.said[0]).toMatchObject({ event: "started", host: "Spring flyer" });
    expect(m.helper.status().test?.host).toBe("Spring flyer");
    await m.helper.stop();
  }, 240_000);
  test("a test without a title is called by what it is, never by its project's key", async () => {
    const m = await mac({ visitors: 1 }), run = JSON.parse(m.play.test.body) as Run;
    run.setup = { ...run.setup, url: SCENE_URL, subject: { type: "page", title: " ", text: "Come to the fair", files: [], fields: {} } };
    await m.helper.tell({ ...m.play, test: { ...m.play.test, host: "~k3f9a2m7q1xz", body: JSON.stringify(run) } });
    expect(m.said[0]).toMatchObject({ event: "started", host: "your page" });
    await m.helper.stop();
  }, 240_000);
  test("obeys a stop from the web, and takes one test at a time", async () => {
    const m = await mac({ visitors: 1 });
    await m.helper.tell(m.play);
    await m.helper.tell(m.play);
    expect(m.said.at(-1)).toMatchObject({ event: "refused" });
  }, 240_000);
  test("a chat app plays the visitors, and Claude isn’t asked", async () => {
    const m = await mac({ visitors: 1, model: "chat/ChatGPT" });
    await m.helper.tell(m.play);
    /** The smallest answer a schema allows. */
    const least = (s: Any): unknown => (s.enum ? s.enum[0] : s.type === "object" ? Object.fromEntries(Object.entries(s.properties as Any).map(([k, v]) => [k, least(v)])) : s.type === "array" ? [] : s.type === "integer" ? 1 : s.type === "boolean" ? true : "Fine");
    let id = 0;
    const tool = async (name: string, args: Any) => { const mine = ++id; await m.helper.tell({ do: "chat", id: mine, tool: name, arguments: args }); return (m.said.find((s) => s.event === "answer" && s.id === mine) as Extract<Says, { event: "answer" }>).result as ToolResult; };
    // Before the chat app calls, climbOS can say it waits for it, and for how long.
    await until(() => m.helper.status().test?.question !== null, 30);
    const before = m.helper.status().test!;
    expect([before.chat, before.called, typeof before.since, before.question]).toEqual([true, null, "number", 1]);
    await m.helper.tell({ do: "status", id: 999 });
    expect(m.said.find((s) => s.event === "answer" && s.id === 999)).toMatchObject({ result: { test: { uuid: before.uuid, called: null }, back: false } });
    let r = await tool("start_test", {}), steps = 0;
    expect(typeof m.helper.status().test?.called).toBe("number");
    const wrong = await tool("act", { question: 99 });
    expect([wrong.isError, (wrong.content[0] as { text: string }).text]).toEqual([true, expect.stringContaining("isn’t the open question")]);
    for (; steps < 40; steps++) {
      const text = (r.content[0] as { text: string }).text;
      if (text.startsWith("THE TEST IS FINISHED")) break;
      const question = Number(/question (\d+)/.exec(text)?.[1]), schema = /follows this schema:\n(.+)$/s.exec(text)?.[1];
      if (schema) r = await tool("answer", { question, answer: least(JSON.parse(schema)) });
      else if (text.includes("interview tool")) r = await tool("interview", { ...(least(chatTools.find((t) => t.name === "interview")!.inputSchema) as Any), question });
      else r = await tool("act", { question, comment: "I have seen enough.", mood: "neutral", action: "leave", leave_reason: "satisfied" });
      expect((r.content[0] as { text: string }).text.includes("climbOS had a problem")).toBe(false);
    }
    expect(steps).toBeLessThan(40);
    await until(() => !m.helper.busy);
    expect([m.db.run().status, m.claude.requests.length, m.db.charged]).toEqual(["finished", 0, 0]);
  }, 90_000);
  test("a chat app that goes quiet leaves the test waiting in climbOS, never on the paid API", async () => {
    const m = await mac({ visitors: 1, model: "chat/Claude Desktop", quiet: 400 });
    await m.helper.tell(m.play);
    await until(() => !m.helper.busy && m.db.status !== "running", 30); // the helper is free a moment before climbOS hears it
    expect([m.db.status, m.claude.requests.length, m.db.charged]).toEqual(["queued", 0, 0]);
    await m.helper.tell({ do: "chat", id: 1, tool: "next", arguments: {} });
    expect(m.said.find((s) => s.event === "answer")).toMatchObject({ result: { isError: false, content: [{ text: expect.stringContaining("next_job") }] } });
  }, 240_000);
  test("only a website on this network may use this network", async () => {
    expect([await reachFor("http://localhost:3000"), await reachFor("http://192.168.1.4/x"), await reachFor("http://93.184.216.34/")]).toMatchObject([{ host: "localhost" }, { host: "192.168.1.4", found: ["192.168.1.4"] }, {}]);
  });
});
