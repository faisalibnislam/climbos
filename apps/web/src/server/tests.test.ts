// Starting an audience test: how many groups may be asked for, and how the spending limit is split between them. Nothing here reaches the cloud.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Run } from "@climbos/engine";

vi.mock("server-only", () => ({}));
const lookup = vi.hoisted(() => vi.fn(async (_host: string) => [{ address: "93.184.216.34", family: 4 }]));
vi.mock("node:dns/promises", () => ({ lookup: (host: string) => lookup(host) }));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(async (name: string) => { if (name === "runs.sets") return []; throw new Error(`Not reached in tests: ${name}`); }),
}));
const { audiencesOf, prepareAudiences, summaryOf } = await import("./tests");
const { KINDS } = await import("@climbos/engine");
const example = ((await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run }).run;
const { DOLLAR } = await import("@climbos/cloud/money");

const who = { token: "t", team: null };
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use: { visitors: "claude-haiku-5-5", report: "claude-haiku-5-5", prepare: "claude-haiku-5-5", situations: "claude-haiku-5-5", check: "claude-haiku-5-5" }, models: false } as unknown as Parameters<typeof prepareAudiences>[2];
const message = (work: () => unknown) => { try { work(); return null; } catch (e) { return (e as Error).message; } };
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);

describe("audience tests", () => {
  test("refuse more than six groups before looking any of them up", () => {
    expect(message(() => audiencesOf({ url: "https://example.com", sets: ["a", "b", "c", "d", "e", "f", "g"] }))).toBe("Choose at most 6 audiences.");
    expect(audiencesOf({ url: "https://example.com", sets: ["a", "b", "a"] })).toEqual(["a", "b"]);
    expect(audiencesOf({ url: "https://example.com", sets: ["a"] })).toBeNull();
  });

  test("the audiences' limits never add up to more than the limit asked for", async () => {
    const parts = await prepareAudiences(who, { url: "https://example.com", spendLimit: 0.25, count: 2 }, start, ["built-in", "built-in-2"]);
    expect(parts.map((p) => p.limit)).toEqual([0.12 * DOLLAR, 0.12 * DOLLAR]);
    expect(parts.reduce((sum, p) => sum + p.limit, 0)).toBeLessThanOrEqual(0.25 * DOLLAR);
    expect((await prepareAudiences(who, { url: "https://example.com", spendLimit: 0.3, count: 2 }, start, ["built-in", "built-in-2", "built-in"])).map((p) => p.limit)).toEqual([0.1 * DOLLAR, 0.1 * DOLLAR, 0.1 * DOLLAR]);
    // Too little for each audience to have the smallest limit of one test.
    expect(await failure(prepareAudiences(who, { url: "https://example.com", spendLimit: 0.15, count: 2 }, start, ["built-in", "built-in-2"]))).toMatch(/too low for 2 audiences/);
  });
  test("a larger audience gets a larger share, as the form shows it", async () => {
    const { audienceShares } = await import("@/lib/ad-limits"), { costsOf } = await import("@/lib/costs"), sets = ["built-in", "built-in-2"];
    const parts = await prepareAudiences(who, { url: "https://example.com", spendLimit: 10, count: 5, counts: { "built-in": 40 } }, start, sets);
    expect(parts.map((p) => p.setup.spendLimit)).toEqual(audienceShares(costsOf(start.use), 10, [40, 5]));
    expect(parts.map((p) => p.limit)).toEqual(parts.map((p) => Math.round(p.setup.spendLimit * DOLLAR)));
    expect(parts[0]!.limit).toBeGreaterThan(2 * parts[1]!.limit);
    expect(parts[0]!.limit + parts[1]!.limit).toBeLessThanOrEqual(10 * DOLLAR);
  });
});

test("a start says which test it was started again from, and a website's says nothing", async () => {
  const { cloud } = await import("./cloud"), { startAudiences, startTest } = await import("./tests"), sent: Record<string, unknown>[] = [];
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => { if (name === "runs.create" || name === "studies.create") { sent.push(args); return { uuid: "n" }; } if (name === "runs.sets") return []; if (name === "models.ofTeam") return { team: "team1", use: start.use }; throw new Error(`Not reached in tests: ${name}`); }) as never);
  const page = { url: "https://example.com", again: "r1", subject: { type: "page", title: "Menu", text: "Soup" } };
  await startTest({ ...who, source: "web" }, page, start); expect(sent[0]).toMatchObject({ again: "r1" });
  await startAudiences({ ...who, source: "web" }, page, start, ["built-in", "built-in-2"]); expect(sent[1]).toMatchObject({ again: "r1" });
  await startTest({ ...who, source: "web" }, { url: "https://example.com", again: "r1" }, start); expect(sent[2]!.again).toBeUndefined();
});

describe("a retest of a report a chat app made", () => {
  test("goes to the same kind of chat test when asked, uses credit only when chosen, and never by itself", async () => {
    const raw = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: { setup: Record<string, unknown>; analysis: { findings: { id: string }[] }; visits: { id: string }[] } };
    const made = { ...raw.run, setup: { ...raw.run.setup, visitorModel: "chat/Claude Desktop", reportModel: "chat/Claude Desktop", signedIn: false } };
    const { cloud } = await import("./cloud"), created: Record<string, unknown>[] = [];
    vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
      if (name === "runs.get") return { status: "finished", host: "shop.com", place: "mac", limit: 5 * DOLLAR, folder: null, body: JSON.stringify({ ...made, visits: [] }), visits: made.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) };
      if (name === "models.ofTeam") return { use: start.use };
      if (name === "runs.create") { created.push(args); return { uuid: args.uuid, status: "queued" }; }
      throw new Error(`Not reached in tests: ${name}`);
    }) as never);
    const { retest } = await import("./tests"), finding = made.analysis.findings[0]!.id, w = { token: "t", team: "team1" as never, source: "web" as const };
    // Nothing chosen: refused, and nothing started.
    expect(await failure(retest(w, "r1", finding))).toMatch(/Claude Desktop made this report/);
    expect(created).toHaveLength(0);
    await retest(w, "r1", finding, { chat: "Claude Desktop" });
    expect(created[0]).toMatchObject({ source: "chat", place: "mac", chat: "Claude Desktop" });
    expect(JSON.parse(String(created[0]!.body)).setup).toMatchObject({ visitorModel: "chat/Claude Desktop", reportModel: "chat/Claude Desktop", parallelVisitors: 1 });
    await retest(w, "r1", finding, { credit: true });
    expect(created[1]).toMatchObject({ source: "web" });
    expect(created[1]!.chat).toBeUndefined();
    expect(JSON.parse(String(created[1]!.body)).setup).toMatchObject({ visitorModel: "claude-haiku-5-5", reportModel: "claude-haiku-5-5" });
    // Anything but a website would be played as it was, so nothing starts, however it is asked.
    for (const [type, noun] of [["page", "page"], ["newsletter", "newsletter"], ["proposal", "proposal"], ["prototype", "prototype"]] as const) {
      Object.assign(made.setup, { subject: { type, title: "Flyer", text: "Hi", files: [], fields: {} } });
      for (const by of [{}, { credit: true }, { chat: "Claude Desktop", macPages: true, macEmails: true }]) expect(await failure(retest(w, "r1", finding, by))).toBe(`This would test the old ${noun} again, so change it and start a new test of the new version.`);
    }
    expect(created).toHaveLength(2);
  });
});

describe("a test about something other than a website", () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const mine = "asset-mine";
  const answer = async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "runs.sets") return [];
    if (name === "models.ofTeam") return { team: "team1" };
    if (name === "assets.info") return (args.ids as string[]).filter((id) => id === mine || id === "asset-video" || id === "asset-same").map((id) => id === "asset-video" ? { id, name: "clip.mp4", mime: "video/mp4", size: 9 } : { id, name: "brief.pdf", mime: "application/pdf", size: 1234 });
    if (name === "assets.uploadUrl") return "https://files.test/upload";
    if (name === "assets.add") return "asset-from-link";
    if (name === "runs.create") return { uuid: args.uuid, status: "queued" };
    throw new Error(`Not reached in tests: ${name}`);
  };
  const SHOWN = "A Page test can show PDFs, pictures and pasted text. Upload one of those instead.";
  const reply = (status: number, body: BodyInit | null = null, type = "application/pdf") => new Response(body, { status, headers: { "content-type": type } });
  const fetched = vi.fn();
  const started = (name: string) => calls.filter((c) => c.name === name);
  const page = { url: "https://shop.example.com", subject: { type: "page" as const, title: "Brief", text: "Hello <b>there</b>" } };
  beforeEach(async () => {
    calls.length = 0; fetched.mockReset(); lookup.mockReset(); lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    const { cloud } = await import("./cloud");
    vi.mocked(cloud).mockImplementation(answer as never);
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "https://files.test/upload") return Response.json({ storageId: "stored-1" });
      return fetched(url, init);
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  test("a page with text is played on the scene address and kept under the brand's host", async () => {
    const { prepare, startTest } = await import("./tests"), { SCENE_URL } = await import("@climbos/scenes");
    const prepared = await prepare(who, page, start);
    expect(prepared.setup.url).toBe(SCENE_URL);
    expect(prepared.setup.subject).toMatchObject({ type: "page", title: "Brief", text: "Hello <b>there</b>", files: [], fields: {} });
    expect(prepared.host).toBe("shop.example.com");
    await startTest({ ...who, source: "web" }, page, start);
    const create = started("runs.create")[0]!.args;
    expect(create.host).toBe("shop.example.com");
    expect(JSON.parse(String(create.body)).setup.url).toBe(SCENE_URL);
  });

  test("a trial condition is refused for a page test, as the API and MCP would send it, before anything is stored", async () => {
    const { startTest } = await import("./tests");
    // What /api/v1/tests and the MCP start_test tool pass on: trial_condition becomes condition.
    for (const condition of ["slow", "largeText", "returning", "interrupted"] as const) {
      expect(await failure(startTest({ ...who, source: "api" }, { ...page, mode: "blind", condition }, start))).toBe("Trial conditions work with a full test of one website.");
    }
    expect(started("runs.create")).toHaveLength(0);
  });

  test("a quick Page test from the New test page prepares three readers", async () => {
    const { prepare } = await import("./tests"), { subjectStart } = await import("../screens/new-test-types"), { blank } = await import("../screens/app");
    const d = { ...blank(), kind: "quick" as const, address: "https://shop.example.com", subject: { type: "page" as const, title: "", text: "Spring menu", files: [] } };
    const prepared = await prepare(who, subjectStart(d), start);
    expect(prepared.setup.personas).toHaveLength(3);
    expect(prepared.setup.quick).toBe(true);
    expect(prepared.setup.subject).toMatchObject({ type: "page", title: "Spring menu", text: "Spring menu" });
  });

  test("the assistant's start_test passes a page on, with the brand's website", async () => {
    const { startInputOf } = await import("./assistant");
    expect(startInputOf({ website: "shop.example.com", mode: "blind", subject: { type: "page", title: "Menu", text: "Soups", link: " https://x.example.com/menu.pdf " } })).toMatchObject({ url: "shop.example.com", mode: "blind", subject: { type: "page", title: "Menu", text: "Soups", link: "https://x.example.com/menu.pdf" } });
    expect(startInputOf({ website: "shop.example.com", mode: "blind" }).subject).toBeUndefined();
  });

  test("the assistant starts a page with a chat app only when the Mac app said it plays pages", async () => {
    const { startWho } = await import("./assistant"), { readInput } = await import("./chat-jobs"), { prepare } = await import("./tests");
    const w = { token: "t", team: "team1" as never, signal: new AbortController().signal, chat: "Claude Desktop" };
    expect(startWho(w)).toMatchObject({ place: "mac", chat: "Claude Desktop", source: "chat" });
    expect(await failure(prepare(startWho(w), page, start))).toBe("This Mac can’t play Page tests yet. Update climbOS, or run the test on climbOS servers.");
    expect(startWho({ ...w, macPages: true })).toMatchObject({ place: "mac", macPages: true });
    expect((await prepare(startWho({ ...w, macPages: true }), page, start)).setup.subject).toMatchObject({ type: "page" });
    expect(startWho({ token: "t", team: "team1" as never, signal: w.signal })).toMatchObject({ place: "cloud", source: "web" });
    // A chat app's later turns read the same answer from the job, so the start doesn't depend on which turn asked.
    expect(readInput({ kind: "assistant", chat: "c1", page: "/app", macPages: true })).toMatchObject({ macPages: true });
    expect(readInput({ kind: "assistant", chat: "c1", page: "/app" })).not.toHaveProperty("macPages");
  });

  test("the assistant's approval card counts readers for a page and visitors for a website", async () => {
    const { cloud } = await import("./cloud");
    vi.mocked(cloud).mockImplementation((async (name: string) => (name === "teams.get" ? { defaults: { visitorCount: 5, spendLimit: 20 * DOLLAR }, use: start.use } : name === "runs.sets" ? [] : null)) as never);
    const { summary } = await import("./assistant"), w = { token: "t", team: "team1" as never };
    expect(await summary(w as never, "start_test", { website: "shop.com", mode: "blind", visitors: 4, subject: { type: "page", title: "Menu" } })).toMatch(/4 readers/);
    expect(await summary(w as never, "start_test", { website: "shop.com", mode: "blind", visitors: 4 })).toMatch(/4 visitors/);
  });

  test("a website test is unchanged", async () => {
    const { prepare } = await import("./tests");
    const prepared = await prepare(who, { url: "https://shop.example.com" }, start);
    expect(prepared.setup.subject).toBeUndefined();
    expect(prepared.setup.url).toBe("https://shop.example.com");
    expect(prepared.host).toBe("shop.example.com");
  });

  test("an uploaded file of the team joins the subject; one of another team is refused", async () => {
    const { prepare } = await import("./tests");
    const prepared = await prepare(who, { ...page, subject: { ...page.subject, text: undefined, files: [mine] } }, start);
    expect(prepared.setup.subject!.files).toEqual([{ name: "brief.pdf", mime: "application/pdf", size: 1234, asset: mine }]);
    expect(await failure(prepare(who, { ...page, subject: { ...page.subject, files: [mine, "asset-theirs"] } }, start))).toBe("One of those files isn’t available. Upload it again.");
  });

  test("a test needs something to look at, and at most ten files", async () => {
    const { prepare } = await import("./tests");
    expect(await failure(prepare(who, { ...page, subject: { type: "page", title: "Brief" } }, start))).toBe("Add some text, a file or a link to test.");
    expect(await failure(prepare(who, { ...page, subject: { ...page.subject, files: Array.from({ length: 11 }, (_, n) => `a${n}`) } }, start))).toMatch(/at most 10 files/);
    expect(await failure(prepare(who, { ...page, subject: { ...page.subject, type: "website" as never } }, start))).toMatch(/subject/);
    expect(await failure(prepare(who, { ...page, other: { url: "https://rival.example.com", relation: "competitor" } }, start))).toBe("Only a website can be compared with another.");
  });

  test("a page is always read with reasons: a task, a goal or blind mode asked for are left out", async () => {
    const { prepare } = await import("./tests");
    for (const asked of [{ mode: "task" as const, task: "Find the price", goal: { page: "https://shop.example.com/buy" } }, { mode: "task" as const, task: "" }, { mode: "blind" as const }]) {
      const { setup } = await prepare(who, { ...page, ...asked }, start);
      expect(setup).toMatchObject({ mode: "motivation", task: "" });
      expect(setup.goal).toBeUndefined();
    }
  });

  test("a page plays on a Mac or with a chat app only when that Mac app said it plays pages", async () => {
    const { prepare, startAudiences } = await import("./tests"), refused = "This Mac can’t play Page tests yet. Update climbOS, or run the test on climbOS servers.";
    expect(await failure(prepare({ ...who, place: "mac" }, page, start))).toBe(refused);
    expect(await failure(prepare({ ...who, place: "mac", chat: "Claude Desktop" }, page, start))).toBe(refused);
    expect(await failure(startAudiences({ ...who, place: "mac", chat: "Claude Desktop", source: "web" }, { ...page, sets: ["a", "b"] }, start, ["a", "b"]))).toBe(refused);
    expect((await prepare({ ...who, place: "mac", macPages: true }, page, start)).setup.subject).toMatchObject({ type: "page" });
    expect((await prepare({ ...who, place: "mac", chat: "Claude Desktop", macPages: true }, page, start)).setup.subject).toMatchObject({ type: "page" });
    // A website test on the Mac needs nothing new.
    expect((await prepare({ ...who, place: "mac" }, { url: "https://shop.example.com" }, start)).setup.url).toBe("https://shop.example.com");
  });

  test("a link is fetched once and stored as a file", async () => {
    fetched.mockResolvedValue(reply(200, new Uint8Array([1, 2, 3]), "application/pdf; charset=binary"));
    const { prepare } = await import("./tests");
    const prepared = await prepare(who, { ...page, subject: { type: "page", title: "Brief", link: "https://docs.example.com/files/brief.pdf" } }, start);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(started("assets.uploadUrl")).toHaveLength(1);
    expect(started("assets.add")[0]!.args).toMatchObject({ file: "stored-1", name: "brief.pdf", mime: "application/pdf", size: 3 });
    expect(prepared.setup.subject).toMatchObject({ link: "https://docs.example.com/files/brief.pdf", files: [{ name: "brief.pdf", mime: "application/pdf", size: 3, asset: "asset-from-link" }] });
  });

  test("a link that needs a sign-in or fails stops the start before anything is kept or held", async () => {
    const { startTest } = await import("./tests"), link = { ...page, subject: { type: "page" as const, title: "Brief", link: "https://docs.example.com/private" } };
    for (const status of [401, 403]) {
      fetched.mockResolvedValue(reply(status));
      expect(await failure(startTest({ ...who, source: "web" }, link, start))).toBe("That link needs a sign-in. Upload the file instead.");
    }
    for (const status of [404, 500]) {
      fetched.mockResolvedValue(reply(status));
      expect(await failure(startTest({ ...who, source: "web" }, link, start))).toBe("That link didn’t open. Try again or upload the file.");
    }
    fetched.mockRejectedValue(new Error("network"));
    expect(await failure(startTest({ ...who, source: "web" }, link, start))).toBe("That link didn’t open. Try again or upload the file.");
    expect(started("runs.create")).toHaveLength(0);
    expect(started("assets.add")).toHaveLength(0);
  });

  test("a link to a private address, a kind of file climbOS can't read, or a huge file is refused", async () => {
    const { prepare } = await import("./tests"), link = (u: string) => ({ ...page, subject: { type: "page" as const, title: "Brief", link: u } });
    expect(await failure(prepare(who, link("http://localhost/x.pdf"), start))).toBe("That link didn’t open. Try again or upload the file.");
    lookup.mockResolvedValueOnce([{ address: "10.0.0.5", family: 4 }]);
    expect(await failure(prepare(who, link("https://sneaky.example.com/x.pdf"), start))).toBe("That link didn’t open. Try again or upload the file.");
    lookup.mockResolvedValueOnce([{ address: "::ffff:127.0.0.1", family: 6 }]);
    expect(await failure(prepare(who, link("https://sneaky6.example.com/x.pdf"), start))).toBe("That link didn’t open. Try again or upload the file.");
    expect(fetched).not.toHaveBeenCalled();
    fetched.mockResolvedValue(reply(200, "x", "application/zip"));
    expect(await failure(prepare(who, link("https://docs.example.com/x.zip"), start))).toBe(SHOWN);
    fetched.mockResolvedValue(new Response("x", { status: 200, headers: { "content-type": "application/pdf", "content-length": String(26 * 1024 * 1024) } }));
    expect(await failure(prepare(who, link("https://docs.example.com/big.pdf"), start))).toBe("That file is over 25 MB. Upload a smaller one.");
    expect(started("assets.add")).toHaveLength(0);
  });

  test("a redirect to a private address is not followed", async () => {
    fetched.mockResolvedValue(new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } }));
    const { prepare } = await import("./tests");
    expect(await failure(prepare(who, { ...page, subject: { type: "page", title: "Brief", link: "https://docs.example.com/go" } }, start))).toBe("That link didn’t open. Try again or upload the file.");
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  test("a link or file the page can't show is refused; a text link becomes the page's text", async () => {
    const { prepare } = await import("./tests"), link = (u: string, text?: string) => ({ ...page, subject: { type: "page" as const, title: "Brief", link: u, ...(text ? { text } : {}) } });
    for (const type of ["video/mp4", "text/html", "message/rfc822"]) {
      fetched.mockResolvedValue(reply(200, "x", type));
      expect(await failure(prepare(who, link("https://docs.example.com/x"), start))).toBe(SHOWN);
    }
    expect(await failure(prepare(who, { ...page, subject: { ...page.subject, files: ["asset-video"] } }, start))).toBe(SHOWN);
    fetched.mockResolvedValue(reply(200, "Plain words", "text/plain; charset=utf-8"));
    const prepared = await prepare(who, link("https://docs.example.com/a.txt"), start);
    expect(prepared.setup.subject).toMatchObject({ text: "Plain words", files: [], link: "https://docs.example.com/a.txt" });
    expect(started("assets.add")).toHaveLength(0);
    fetched.mockResolvedValue(reply(200, "x".repeat(100_001), "text/plain"));
    expect(await failure(prepare(who, link("https://docs.example.com/long.txt"), start))).toBe("That text is over 100,000 characters. Paste the part you want tested.");
  });

  test("the connection goes to the address that was checked", async () => {
    fetched.mockResolvedValue(reply(200, new Uint8Array([1]), "application/pdf"));
    const { prepare } = await import("./tests");
    await prepare(who, { ...page, subject: { type: "page", title: "Brief", link: "https://docs.example.com/a.pdf" } }, start);
    expect(fetched.mock.calls[0]![1].dispatcher).toBeDefined();
  });

  test("more reserved IPv6 forms are refused", async () => {
    const { prepare } = await import("./tests");
    for (const address of ["64:ff9b::7f00:1", "2002:7f00:1::1", "::7f00:1", "::ffff:7f00:1"]) {
      lookup.mockResolvedValueOnce([{ address, family: 6 }]);
      expect(await failure(prepare(who, { ...page, subject: { type: "page", title: "Brief", link: "https://six.example.com/a.pdf" } }, start))).toBe("That link didn’t open. Try again or upload the file.");
    }
    expect(fetched).not.toHaveBeenCalled();
  });

  test("an audience test checks everything else before it fetches the link", async () => {
    const { prepareAudiences } = await import("./tests");
    expect(await failure(prepareAudiences(who, { ...page, spendLimit: 0.15, count: 2, subject: { type: "page", title: "Brief", link: "https://docs.example.com/a.pdf" } }, start, ["built-in", "built-in-2"]))).toMatch(/too low/);
    expect(await failure(prepareAudiences(who, { ...page, url: "nonsense", subject: { type: "page", title: "Brief", link: "https://docs.example.com/a.pdf" } }, start, ["built-in", "built-in-2"]))).toBeTruthy();
    expect(fetched).not.toHaveBeenCalled();
  });

  test("an odd link name doesn't break, and two files with one name are told apart", async () => {
    fetched.mockResolvedValue(reply(200, new Uint8Array([1]), "application/pdf"));
    const { prepare } = await import("./tests");
    const prepared = await prepare(who, { ...page, subject: { type: "page", title: "Brief", files: ["asset-same"], link: "https://docs.example.com/brief.pdf" } }, start);
    expect(prepared.setup.subject!.files.map((f) => f.name)).toEqual(["brief.pdf", "brief (2).pdf"]);
    fetched.mockResolvedValue(reply(200, new Uint8Array([1]), "application/pdf"));
    await expect(prepare(who, { ...page, subject: { type: "page", title: "Brief", link: "https://docs.example.com/%E0%A4%A.pdf" } }, start)).resolves.toBeTruthy();
  });

  test("a text link with nothing in it is refused, and its charset is honoured", async () => {
    const { prepare } = await import("./tests"), link = { ...page, subject: { type: "page" as const, title: "Brief", link: "https://docs.example.com/a.txt" } };
    for (const body of ["", "  \n "]) {
      fetched.mockResolvedValue(reply(200, body, "text/plain"));
      expect(await failure(prepare(who, link, start))).toBe("That link has no text in it. Upload a file or paste the text.");
    }
    fetched.mockResolvedValue(reply(200, new Uint8Array([0x63, 0x61, 0x66, 0xe9]), "text/plain; charset=iso-8859-1"));
    expect((await prepare(who, link, start)).setup.subject!.text).toBe("café");
    fetched.mockResolvedValue(reply(200, new Uint8Array([0x63, 0x61, 0x66, 0xc3, 0xa9]), "text/plain; charset=nonsense"));
    expect((await prepare(who, link, start)).setup.subject!.text).toBe("café");
  });

  test("a Teredo address is refused", async () => {
    const { prepare } = await import("./tests");
    lookup.mockResolvedValueOnce([{ address: "2001:0:4136:e378:8000:63bf:3fff:fdd2", family: 6 }]);
    expect(await failure(prepare(who, { ...page, subject: { type: "page", title: "Brief", link: "https://t.example.com/a.txt" } }, start))).toBe("That link didn’t open. Try again or upload the file.");
  });
});

describe("what programs read of a finished test", () => {
  const KEYS = ["site", "quick_check", "mode", "task", "visitors", "finished", "analysis", "technical", "failure"];
  const of = (type: string | null, fields: Record<string, string> = {}, path = "/"): Run => {
    const visits = example.visits.filter((v) => v.interview && "finished" in v.status).slice(0, 4).map((v) => ({ ...v, steps: [{ ...v.steps[0]!, url: `https://scene.climbos.invalid${path}` }] }));
    return { ...example, visits, setup: { ...example.setup, personas: visits.map((v) => v.persona), subject: type ? { type: type as "searchAd", title: "emergency plumber", files: [], fields } : undefined } };
  };
  test("a website's and a page's are as they always were", () => {
    expect(Object.keys(summaryOf(example))).toEqual(KEYS);
    // A program can tell a website that kept climbOS out from any other failure, and which address it was.
    expect(summaryOf({ ...example, status: "failed", failure: "The website didn’t open.", refused: { host: "www.shop.example", shop: true, key: "shop.example" } })).toMatchObject({ failure: "The website didn’t open.", failure_code: "site_refused", refused_at: "www.shop.example" });
    expect(Object.keys(summaryOf(of("page")))).toEqual(KEYS);
  });
  test("a deck's says how far its readers got, as the report does", () => {
    const run = of("deck"), read = { ...run, visits: run.visits.map((v, i) => ({ ...v, leaveReason: i ? "satisfied" as const : "confused" as const, steps: [{ ...v.steps[0]!, pageTitle: "Slide 1 of 1: Hello" }] })) };
    expect(summaryOf(read)).toMatchObject({ how_far_readers_got: { readers: 4, slides: [{ number: 1, title: "Hello", says: "4 of 4 saw it, 3 read to the end, 1 left here" }] } });
    expect(summaryOf(of("jobPost"))).not.toHaveProperty("how_far_readers_got");
  });
  test("a search ad's has its searchers, its headlines, why it has no grade and what it can't tell", () => {
    const fields = { headlines: "A\nB\nC", descriptions: "D\nE", seed: "one" }, run = of("searchAd", fields, "/ad/own"), r = summaryOf(run);
    expect(Object.keys(r)).toEqual([...KEYS, "searchers", "headlines", "no_grade", "note"]);
    expect(r).toMatchObject({ searchers: { searchers: 4, clicked: 4 }, no_grade: null, note: KINDS.searchAd!.caveat });
    expect((r as { headlines: { text: string }[] }).headlines.map((h) => h.text)).toEqual(["A", "B", "C", "D", "E"]);
    const missed = of("searchAd", fields);
    expect(summaryOf({ ...missed, visits: missed.visits.map((v) => ({ ...v, interview: { ...v.interview!, noticed: false } })) })).toMatchObject({ searchers: { clicked: 0 }, no_grade: "No grade: too few searchers noticed the ad." });
  });
  test("an email's has what its readers did in the inbox and what it can't tell", () => {
    for (const type of ["newsletter", "coldEmail"] as const) {
      const r = summaryOf(of(type, {}, "/email"));
      expect(Object.keys(r)).toEqual([...KEYS, "readers", "note"]);
      expect(r).toMatchObject({ readers: { readers: 4, opened: 4, replied: 0 }, note: KINDS[type]!.caveat });
    }
  });
});

describe("a person's work and media", () => {
  test("are optional, and checked when given", async () => {
    const { persona } = await import("./tests"), { personas } = await import("@climbos/engine");
    const plain = personas[0]!, work = { level: "director", industry: "software", companySize: "51-200", buys: "decides" }, media = { networks: ["linkedin", "x"], inbox: "busy", adBlocker: true };
    expect(persona.safeParse(plain).success).toBe(true);
    expect(persona.parse({ ...plain, work, media })).toMatchObject({ work, media });
    expect(persona.safeParse({ ...plain, work: { ...work, level: "boss" } }).success).toBe(false);
    expect(persona.safeParse({ ...plain, work: { ...work, industry: "" } }).success).toBe(false);
    expect(persona.safeParse({ ...plain, media: { ...media, networks: ["myspace"] } }).success).toBe(false);
    expect(persona.parse({ ...plain, media: { ...media, networks: ["x", "x"] } }).media!.networks).toEqual(["x"]);
  });
});
