// Starting a newsletter or cold email test on the server: what is read, what is refused, and which pictures are fetched once. Nothing here reaches the cloud, DNS or the internet.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
const lookup = vi.hoisted(() => vi.fn(async (_host: string) => [{ address: "93.184.216.34", family: 4 }]));
vi.mock("node:dns/promises", () => ({ lookup: (host: string) => lookup(host) }));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(),
}));
const { DOLLAR } = await import("@climbos/cloud/money");
const { prepare, retest } = await import("./tests");
const { cloud } = await import("./cloud");

const NO_EMAILS = "This Mac can’t play email tests yet. Update climbOS, or run the test on climbOS servers.";
const NO_PAGES = "This Mac can’t play Page tests yet. Update climbOS, or run the test on climbOS servers.";
const who = { token: "t", team: null };
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use: { visitors: "claude-haiku-5-5", report: "claude-haiku-5-5", prepare: "claude-haiku-5-5", situations: "claude-haiku-5-5", check: "claude-haiku-5-5" }, models: false } as unknown as Parameters<typeof prepare>[2];
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
const PNG = (size = 16) => { const b = new Uint8Array(size); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b; };

/** The team's uploads: what assets.info says of them, and the bytes behind their storage address. */
const uploads = new Map<string, { name: string; mime: string; bytes: Uint8Array }>();
const calls: { name: string; args: Record<string, unknown> }[] = [];
const called = (name: string) => calls.filter((c) => c.name === name);
let added = 0;
/** What the internet answers, by address. Anything else fails. */
const web = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const eml = (headers: string, body = "<p>Hello from the shop</p>") => new TextEncoder().encode(`${headers}MIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${body}\r\n`);
const html = (body: string) => `<html><body>${body}</body></html>`;
const newsletter = (subject: Record<string, unknown>) => ({ url: "https://shop.example.com", subject: { type: "newsletter" as const, ...subject } });
const pasted = (body: string, fields: Record<string, string> = {}) => newsletter({ title: "Spring picks", text: html(body), fields: { format: "html", fromName: "Pine Shop", fromAddress: "news@shop.example.com", ...fields } });
const fetchedFiles = (files: { source?: string }[]) => files.filter((f) => f.source);

beforeEach(() => {
  calls.length = 0; uploads.clear(); added = 0; web.mockReset(); lookup.mockReset(); lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "runs.sets") return [];
    if (name === "models.ofTeam") return { team: "team1" };
    if (name === "assets.info") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, name: u.name, mime: u.mime, size: u.bytes.byteLength }] : []; });
    if (name === "assets.sources") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, mime: u.mime, url: `https://files.invalid/${id}` }] : []; });
    if (name === "assets.uploadUrl") return "https://files.test/upload";
    if (name === "assets.add") return `kept-${++added}`;
    throw new Error(`Not reached in tests: ${name}`);
  }) as never);
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit = {}) => {
    const u = String(url);
    if (u === "https://files.test/upload") return Response.json({ storageId: "stored-1" });
    if (u.startsWith("https://files.invalid/")) return new Response(uploads.get(u.slice("https://files.invalid/".length))!.bytes as BlobPart);
    return web(u, init);
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("an email test from pasted HTML", () => {
  test("prepares a newsletter with a seed and the brand's host", async () => {
    const { setup, host } = await prepare(who, pasted("<p>Hi</p>", { preview: "New in this week" }), start);
    expect(host).toBe("shop.example.com");
    expect(setup.subject).toMatchObject({ type: "newsletter", title: "Spring picks", files: [], fields: { format: "html", preview: "New in this week", fromName: "Pine Shop", fromAddress: "news@shop.example.com", brand: "shop.example.com" } });
    expect(setup.subject!.fields.seed).toMatch(/^[0-9a-f]{8}$/);
    // Readers find it with reasons, like a page.
    expect(setup.mode).toBe("motivation");
  });

  test("keeps a seed it was given, and always takes the brand from the test's own website", async () => {
    const { setup } = await prepare(who, pasted("<p>Hi</p>", { seed: "0a1b2c3d", brand: "elsewhere.example" }), start);
    expect(setup.subject!.fields).toMatchObject({ seed: "0a1b2c3d", brand: "shop.example.com" });
  });

  test("refuses fields an email test doesn't have, a format it can't read and a From that isn't an address", async () => {
    expect(await failure(prepare(who, pasted("<p>Hi</p>", { colour: "red" }), start))).toBe("An email test can’t use colour. Use preview, fromName, fromAddress or format.");
    expect(await failure(prepare(who, pasted("<p>Hi</p>", { format: "pdf" }), start))).toBe("format: use text or html.");
    for (const fromAddress of ["news@shop", "news shop@shop.example.com", "@shop.example.com", "news@@shop.example.com"]) {
      expect(await failure(prepare(who, pasted("<p>Hi</p>", { fromAddress }), start))).toBe("Type the From address as name@example.com.");
    }
    expect((await prepare(who, pasted("<p>Hi</p>", { fromAddress: "Hello@Mail.Shop.Example.COM" }), start)).setup.subject!.type).toBe("newsletter");
  });

  test("needs something to read", async () => {
    expect(await failure(prepare(who, newsletter({ title: "Spring picks", fields: { fromAddress: "news@shop.example.com" } }), start))).toBe("Add some text, a file or a link to test.");
  });

  test("a page still needs its title, in the same words as before", async () => {
    expect(await failure(prepare(who, { url: "https://shop.example.com", subject: { type: "page", text: "Hi" } as never }, start))).toMatch(/^subject\.title: /);
    expect(await failure(prepare(who, { url: "https://shop.example.com", subject: { type: "page", title: "  ", text: "Hi" } }, start))).toMatch(/^subject\.title: /);
  });
});

describe("an email test from an .eml file", () => {
  test("takes the subject line and From from the file when none was typed", async () => {
    uploads.set("asset-eml", { name: "spring.eml", mime: "message/rfc822", bytes: eml("From: Pine Shop <hello@pine.example>\r\nTo: you@example.com\r\nSubject: =?UTF-8?B?T3VyIHNwcmluZyBwaWNrcyDwn4yx?=\r\n") });
    const { setup } = await prepare(who, newsletter({ files: ["asset-eml"] }), start);
    expect(setup.subject).toMatchObject({ type: "newsletter", title: "Our spring picks 🌱", files: [{ name: "spring.eml", mime: "message/rfc822", asset: "asset-eml" }] });
    expect(setup.subject!.fields.fromAddress).toBeUndefined();
    expect(called("assets.sources")[0]!.args).toMatchObject({ ids: ["asset-eml"] });
  });

  test("an .eml stored without a real type is still read by its name", async () => {
    uploads.set("asset-eml", { name: "spring.eml", mime: "application/octet-stream", bytes: eml("From: hello@pine.example\r\nSubject: Picks\r\n") });
    expect((await prepare(who, newsletter({ files: ["asset-eml"] }), start)).setup.subject).toMatchObject({ title: "Picks", files: [{ mime: "message/rfc822" }] });
  });

  test("with no subject line or From anywhere, asks for them in plain words", async () => {
    uploads.set("asset-eml", { name: "bare.eml", mime: "message/rfc822", bytes: eml("To: you@example.com\r\n") });
    expect(await failure(prepare(who, newsletter({ files: ["asset-eml"] }), start))).toBe("Add the subject line.");
    expect(await failure(prepare(who, newsletter({ title: "Picks", files: ["asset-eml"] }), start))).toBe("Type the address this email is sent from.");
    // Typed words win over the file's.
    expect((await prepare(who, newsletter({ title: "Picks", files: ["asset-eml"], fields: { fromAddress: "news@shop.example.com" } }), start)).setup.subject!.title).toBe("Picks");
  });

  test("reads one email: a second email file, or a PDF, is refused", async () => {
    uploads.set("a", { name: "a.eml", mime: "message/rfc822", bytes: eml("From: a@pine.example\r\nSubject: A\r\n") });
    uploads.set("b", { name: "b.html", mime: "text/html", bytes: new TextEncoder().encode("<p>B</p>") });
    uploads.set("pdf", { name: "brief.pdf", mime: "application/pdf", bytes: new Uint8Array([1]) });
    expect(await failure(prepare(who, newsletter({ files: ["a", "b"] }), start))).toBe("Add one email: an .eml or .html file, pasted text or a link.");
    expect(await failure(prepare(who, newsletter({ files: ["pdf"] }), start))).toBe("An email test reads an .eml or .html file, pasted text or a link to the web version. Use one of those instead.");
  });
});

describe("an email test from a link to its web version", () => {
  test("is kept as an .html file, and its relative pictures are read against the link", async () => {
    web.mockImplementation(async (url) => url === "https://news.example.com/issues/12" ? new Response(html(`<img src="/img/hero.png" alt="Hero"><p>Hello</p>`), { headers: { "content-type": "text/html; charset=utf-8" } })
      : url === "https://news.example.com/img/hero.png" ? new Response(PNG() as BlobPart, { headers: { "content-type": "image/png" } }) : Response.error());
    const { setup } = await prepare(who, newsletter({ title: "Issue 12", link: "https://news.example.com/issues/12", fields: { fromAddress: "news@shop.example.com" } }), start);
    expect(setup.subject!.files).toEqual([
      { name: "12.html", mime: "text/html", size: expect.any(Number), asset: "kept-1" },
      { name: "remote-1.png", mime: "image/png", size: 16, asset: "kept-2", source: "https://news.example.com/img/hero.png" },
    ]);
  });

  test("a slow link leaves its pictures only what is left of one 30-second wait", async () => {
    vi.useFakeTimers();
    web.mockImplementation(async (url, init) => url === "https://news.example.com/issues/12"
      ? await new Promise<Response>((done) => setTimeout(() => done(new Response(html(`${Array.from({ length: 12 }, (_, n) => `<img src="https://img.example.com/hung-${n}.png" width="300" height="200">`).join("")}<p>Hello</p>`), { headers: { "content-type": "text/html; charset=utf-8" } })), 20_000))
      : await new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted")))));
    let done: Awaited<ReturnType<typeof prepare>> | Error | undefined;
    prepare(who, newsletter({ title: "Issue 12", link: "https://news.example.com/issues/12", fields: { fromAddress: "news@shop.example.com" } }), start).then((r) => { done = r; }, (e: Error) => { done = e; });
    await vi.advanceTimersByTimeAsync(30_500);
    expect(done).toBeDefined();
    if (done instanceof Error) throw done;
    expect(fetchedFiles(done!.setup.subject!.files)).toEqual([]);
  });

  test("a page whose charset is only in its HTTP header is kept so it reads the same later", async () => {
    const latin1 = Uint8Array.from([...`<html><body><p>Caf\u00e9 cr\u00e8me</p></body></html>`].map((c) => c.charCodeAt(0)));
    web.mockImplementation(async () => new Response(latin1 as BlobPart, { headers: { "content-type": "text/html; charset=iso-8859-1" } }));
    const sent: Uint8Array[] = [], stubbed = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit = {}) => {
      if (String(url) === "https://files.test/upload") sent.push(new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()));
      return stubbed(url, init);
    });
    await prepare(who, newsletter({ title: "Issue 12", link: "https://news.example.com/issues/12", fields: { fromAddress: "news@shop.example.com" } }), start);
    const { emailOf } = await import("@climbos/email");
    const again = await emailOf({ type: "newsletter", title: "Issue 12", files: [], fields: {} }, [{ name: "12.html", mime: "text/html", bytes: sent[0]! }]);
    expect(again.html).toContain("Café crème");
  });

  test("a link that isn't a web page is refused in the email's words", async () => {
    web.mockResolvedValue(new Response("x", { headers: { "content-type": "application/pdf" } }));
    expect(await failure(prepare(who, newsletter({ title: "Issue 12", link: "https://news.example.com/x.pdf", fields: { fromAddress: "news@shop.example.com" } }), start))).toBe("An email test reads an .eml or .html file, pasted text or a link to the web version. Use one of those instead.");
  });
});

describe("remote pictures in an email (review focus 2)", () => {
  test("only a good picture is kept; private, redirected, wrong, huge and hung ones are left out, within 30 seconds", async () => {
    vi.useFakeTimers();
    lookup.mockImplementation(async (host) => [{ address: host === "loop.example.com" ? "127.0.0.1" : "93.184.216.34", family: 4 }]);
    const big = PNG(3 * 1024 * 1024);
    web.mockImplementation(async (url, init) => {
      switch (url) {
        case "https://img.example.com/redirect.png": return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } });
        case "https://img.example.com/logo.svg": return new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } });
        case "https://img.example.com/fake.png": return new Response("<html>not a picture</html>", { headers: { "content-type": "image/png" } });
        case "https://img.example.com/big.png": return new Response(big as BlobPart, { headers: { "content-type": "image/png" } });
        case "https://img.example.com/big-said.png": return new Response(PNG() as BlobPart, { headers: { "content-type": "image/png", "content-length": String(big.byteLength) } });
        case "https://img.example.com/hung.png": return await new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
        case "https://img.example.com/good.png": return new Response(PNG() as BlobPart, { headers: { "content-type": "image/png" } });
        default: throw new Error(`Not reached: ${url}`);
      }
    });
    const pictures = ["https://loop.example.com/a.png", "https://img.example.com/redirect.png", "https://img.example.com/logo.svg", "https://img.example.com/fake.png", "https://img.example.com/big.png", "https://img.example.com/big-said.png", "https://img.example.com/hung.png", "https://img.example.com/good.png"];
    let done: Awaited<ReturnType<typeof prepare>> | Error | undefined;
    prepare(who, pasted(pictures.map((p) => `<img src="${p}" width="300" height="200">`).join("")), start).then((r) => { done = r; }, (e: Error) => { done = e; });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(done).toBeDefined();
    if (done instanceof Error) throw done;
    expect(done!.setup.subject!.files).toEqual([{ name: "remote-1.png", mime: "image/png", size: 16, asset: "kept-1", source: "https://img.example.com/good.png" }]);
    // The private name was never fetched, and the redirect wasn't followed.
    expect(web.mock.calls.map((c) => c[0])).not.toContain("https://loop.example.com/a.png");
    expect(web.mock.calls.map((c) => c[0]).some((u) => u.includes("169.254"))).toBe(false);
    expect(called("assets.add")).toHaveLength(1);
  });

  test("25 pictures keep the first 20, and a 1×1 pixel is never fetched", async () => {
    web.mockImplementation(async () => new Response(PNG() as BlobPart, { headers: { "content-type": "image/png" } }));
    const many = Array.from({ length: 25 }, (_, n) => `https://img.example.com/p${n}.png`);
    const { setup } = await prepare(who, pasted(`<img src="https://img.example.com/open.gif" width="1" height="1">${many.map((p) => `<img src="${p}">`).join("")}`), start);
    expect(fetchedFiles(setup.subject!.files).map((f) => f.source)).toEqual(many.slice(0, 20));
    expect(web.mock.calls.map((c) => c[0]).sort()).toEqual(many.slice(0, 20).sort());
  });

  test("fetchImages confirms each picture by its first bytes", async () => {
    const { fetchImages } = await import("./email-images");
    const gif = new TextEncoder().encode("GIF89a.....");
    const webp = new Uint8Array([...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WEBPVP8 ")]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    const served: Record<string, [Uint8Array, string]> = { "https://i.example.com/a.gif": [gif, "image/gif"], "https://i.example.com/b.webp": [webp, "image/webp"], "https://i.example.com/c.jpg": [jpeg, "image/jpeg"], "https://i.example.com/d.jpg": [PNG(), "image/jpeg"] };
    web.mockImplementation(async (url) => new Response(served[url]![0] as BlobPart, { headers: { "content-type": served[url]![1] } }));
    expect((await fetchImages(Object.keys(served))).map((i) => [i.url, i.mime])).toEqual([["https://i.example.com/a.gif", "image/gif"], ["https://i.example.com/b.webp", "image/webp"], ["https://i.example.com/c.jpg", "image/jpeg"]]);
  });
});

describe("an email test on a Mac", () => {
  const cold = { url: "https://shop.example.com", subject: { type: "coldEmail" as const, title: "Quick question", text: "Hi Sam, a quick question about your stock.", fields: { fromAddress: "ana@shop.example.com" } } };
  const page = { url: "https://shop.example.com", subject: { type: "page" as const, title: "Brief", text: "Hello" } };

  test("runs only where the Mac app said it plays emails", async () => {
    expect(await failure(prepare({ ...who, place: "mac" }, cold, start))).toBe(NO_EMAILS);
    expect(await failure(prepare({ ...who, place: "mac", macPages: true }, cold, start))).toBe(NO_EMAILS);
    expect(await failure(prepare({ ...who, place: "mac", chat: "Claude Desktop", macPages: true }, cold, start))).toBe(NO_EMAILS);
    expect((await prepare({ ...who, place: "mac", macEmails: true }, cold, start)).setup.subject).toMatchObject({ type: "coldEmail", title: "Quick question" });
    expect((await prepare(who, cold, start)).setup.subject!.type).toBe("coldEmail");
  });

  test("a Page test still asks only about pages", async () => {
    expect(await failure(prepare({ ...who, place: "mac", macEmails: true }, page, start))).toBe(NO_PAGES);
    expect((await prepare({ ...who, place: "mac", macPages: true }, page, start)).setup.subject).toMatchObject({ type: "page" });
  });

  test("an email is never retested: its old version would be played again", async () => {
    const raw = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: { setup: Record<string, unknown>; analysis: { findings: { id: string }[] }; visits: { id: string }[] } };
    const made = { ...raw.run, setup: { ...raw.run.setup, signedIn: false, subject: { type: "newsletter", title: "Picks", text: "Hi", files: [], fields: { seed: "0a1b2c3d" } } } };
    const created: Record<string, unknown>[] = [];
    vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
      if (name === "runs.get") return { status: "finished", host: "shop.com", place: "mac", limit: 5 * DOLLAR, folder: null, body: JSON.stringify({ ...made, visits: [] }), visits: made.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) };
      if (name === "runs.create") { created.push(args); return { uuid: args.uuid, status: "queued" }; }
      throw new Error(`Not reached in tests: ${name}`);
    }) as never);
    const w = { token: "t", team: "team1" as never, source: "web" as const }, finding = made.analysis.findings[0]!.id;
    expect(await failure(retest(w, "r1", finding, { macEmails: true }))).toBe("This would test the old newsletter again, so change it and start a new test of the new version.");
    expect(created).toEqual([]);
  });
});

describe("the assistant, MCP and API speak of email tests", () => {
  test("the assistant's start_test passes an email's fields on and counts its readers", async () => {
    const { startInputOf, summary } = await import("./assistant");
    expect(startInputOf({ website: "shop.example.com", mode: "motivation", subject: { type: "coldEmail", text: "Hi Sam", from_name: "Ana", from_address: "ana@shop.example.com", preview: "A quick one" } }).subject).toEqual({ type: "coldEmail", title: "", text: "Hi Sam", link: undefined, fields: { fromName: "Ana", fromAddress: "ana@shop.example.com", preview: "A quick one" } });
    expect(startInputOf({ website: "shop.example.com", mode: "blind", subject: { type: "page", title: "Menu", text: "Soups" } }).subject).toEqual({ type: "page", title: "Menu", text: "Soups", link: undefined });
    vi.mocked(cloud).mockImplementation((async (name: string) => (name === "teams.get" ? { defaults: { visitorCount: 5, spendLimit: 20 * DOLLAR }, use: start.use } : name === "runs.sets" ? [] : null)) as never);
    expect(await summary({ token: "t", team: "team1" } as never, "start_test", { website: "shop.com", mode: "motivation", visitors: 4, subject: { type: "newsletter", title: "Spring picks" } })).toMatch(/^Test the newsletter “Spring picks” for shop\.com: 4 readers/);
    expect(await summary({ token: "t", team: "team1" } as never, "start_test", { website: "shop.com", mode: "blind", visitors: 4, subject: { type: "page", title: "Menu" } })).toMatch(/^Test the page “Menu” for shop\.com: 4 readers/);
  });
});
