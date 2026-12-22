// Reading a listing's public page: robots.txt is asked first, a page that refuses is asked once and never another way, and what comes back is plain words. Nothing here reaches the internet.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
const lookup = vi.hoisted(() => vi.fn(async (_host: string) => [{ address: "93.184.216.34", family: 4 }]));
vi.mock("node:dns/promises", () => ({ lookup: (host: string) => lookup(host) }));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(async (name: string) => ({ "teams.get": { role: "member" } })[name] ?? {}), env: () => "https://runner.test", site: () => "https://climbos.test",
}));
const { robotsAllow } = await import("./link");
const { LISTING_REFUSED, NO_LISTING, readListing } = await import("./listing");
const { cloud } = await import("./cloud");

const PAGE = "https://store.example/apps/larkfield", ROBOTS = "https://store.example/robots.txt";
const signal = () => new AbortController().signal;
const html = (body: string, head = "") => new Response(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
const ld = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data).replaceAll("</", "<\\/")}</script>`;
const app = { "@context": "https://schema.org", "@type": "SoftwareApplication", name: "Larkfield: Meal Planner", description: "Plan a week of meals.\nShop once.", applicationCategory: "Food", author: { "@type": "Organization", name: "Larkfield Labs" }, offers: { "@type": "Offer", price: "2.99", priceCurrency: "USD" }, image: "/icon.png", screenshot: ["https://pics.example/1.png", { "@type": "ImageObject", url: "https://pics.example/2.png" }, "javascript:alert(1)"] };
let asked: string[], answers: Record<string, () => Response>;
beforeEach(() => {
  asked = []; answers = { [ROBOTS]: () => new Response("", { status: 404 }) };
  lookup.mockReset(); lookup.mockImplementation(async () => [{ address: "93.184.216.34", family: 4 }]);
  vi.stubGlobal("fetch", async (url: string | URL) => { asked.push(String(url)); const a = answers[String(url)]; if (!a) throw new Error(`Not asked in tests: ${url}`); return a(); });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const read = async (page: () => Response) => { answers[PAGE] = page; return await readListing(PAGE, signal()); };

describe("robots.txt", () => {
  const says = async (r: () => Response, path = "/apps/larkfield?hl=en") => { answers[ROBOTS] = r; return await robotsAllow(`https://store.example${path}`, signal()); };
  const text = (t: string) => () => new Response(t, { headers: { "content-type": "text/plain" } });
  test("only a file that allows the path, or no file, is permission", async () => {
    expect(await says(() => new Response("", { status: 404 }))).toBe(true);
    expect(await says(text("User-agent: *\nDisallow: /private"))).toBe(true);
    expect(await says(text("User-agent: *\nDisallow: /apps"))).toBe(false);
    expect(await says(text("User-agent: *\nDisallow: /*?hl="))).toBe(false);
    expect(await says(text("User-agent: climbOS\nDisallow: /\n\nUser-agent: *\nAllow: /"))).toBe(false);
    for (const status of [401, 403, 429, 500, 503]) expect([status, await says(() => new Response("", { status }))]).toEqual([status, false]);
    expect(await says(() => { throw new Error("offline"); })).toBe(false);
    expect(await says(text(`User-agent: *\nDisallow:\n${"#".repeat(600_000)}`))).toBe(false);
    expect(new Set(asked)).toEqual(new Set([ROBOTS]));
  });
  test("a file that never ends is given up on after five seconds", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", (_url: string, o: RequestInit) => new Promise((_, no) => { if (o.signal!.aborted) no(o.signal!.reason); o.signal!.addEventListener("abort", () => no(o.signal!.reason)); }));
    const said = robotsAllow(PAGE, signal());
    await vi.advanceTimersByTimeAsync(5001);
    expect(await said).toBe(false);
  });
});

describe("a listing's page", () => {
  test("what the page says of itself fills the form, and its pictures stay addresses", async () => {
    expect(await read(() => html("<h1>Something else</h1>", `${ld({ "@type": "Organization", name: "A store" })}${ld(app)}`))).toEqual({
      name: "Larkfield: Meal Planner", subtitle: "", maker: "Larkfield Labs", category: "Food", price: "$2.99", text: "Plan a week of meals.\nShop once.", icon: "https://store.example/icon.png", shots: ["https://pics.example/1.png", "https://pics.example/2.png"],
    });
    expect(asked).toEqual([ROBOTS, PAGE]);
  });
  test("a mobile app in a graph, a free one, and the page's own tags when there is no such block", async () => {
    expect(await read(() => html("", ld({ "@graph": [{ "@type": "WebPage", name: "Page" }, { ...app, "@type": ["Thing", "MobileApplication"], offers: [{ price: 0 }], publisher: "Larkfield Ltd", author: undefined, applicationCategory: "https://schema.org/HealthApplication" }] })))).toMatchObject({ name: "Larkfield: Meal Planner", maker: "Larkfield Ltd", price: "", category: "Health" });
    expect(await read(() => html("", `<script type="application/ld+json">{ broken</script><meta property="og:title" content="Larkfield &amp; Co"><meta property="og:description" content="Meals, planned."><meta property="og:image" content="/share.png">`))).toEqual({ name: "Larkfield & Co", subtitle: "", maker: "", category: "", price: "", text: "Meals, planned.", icon: null, shots: ["https://store.example/share.png"] });
  });
  test("a price keeps its currency, however its thousands are written", async () => {
    for (const [price, said] of [["1,299.00", "$1,299.00"], ["1299", "$1,299.00"], ["1.299,00", "$1,299.00"], ["2,99", "$2.99"], ["1,299", "$1,299.00"], ["0.00", ""], ["from 3", "from 3"]] as const) expect([price, ((await read(() => html("", ld({ ...app, offers: { price, priceCurrency: "USD" } })))) as { price: string }).price]).toEqual([price, said]);
  });
  test("hostile text comes back as plain words, cut to what a listing holds", async () => {
    const got = await read(() => html("", ld({ ...app, name: "</script><script>alert(1)", description: `Good\u0000\u202e &lt;img src=x onerror=alert(1)&gt; app <b>now</b> ${"é".repeat(5000)}` })));
    if ("refused" in got) throw new Error(got.refused);
    expect(got.name).toBe("alert(1)");
    expect(got.text.startsWith("Good app now é")).toBe(true);
    expect([...got.text]).toHaveLength(4000);
    const began = Date.now(), nested = await read(() => html("", ld({ ...app, description: `${"<".repeat(40_000)}${"a>".repeat(20_000)}Done` })));
    expect([Date.now() - began < 1000, "refused" in nested ? null : /[<>]/.test(nested.text)]).toEqual([true, false]);
    const long = await read(() => html("", ld({ ...app, name: "👩‍👩‍👧".repeat(200), screenshot: Array.from({ length: 30 }, (_, i) => `/${i}.png`) })));
    expect("refused" in long ? null : [long.name === "👩‍👩‍👧".repeat(long.name.length / 8), long.name.length <= 800, long.shots.length]).toEqual([true, true, 8]);
  });
  test("a page that refuses is asked once and never another way", async () => {
    for (const status of [401, 403, 429, 451]) { asked = []; expect(await read(() => new Response("no", { status }))).toEqual({ refused: LISTING_REFUSED }); expect(asked).toEqual([ROBOTS, PAGE]); }
    asked = [];
    expect(await read(() => html("<h1>Verify you are human</h1><p>This takes a moment.</p>", "<title>Just a moment...</title><meta property=og:title content=Store>"))).toEqual({ refused: LISTING_REFUSED });
    expect(asked).toEqual([ROBOTS, PAGE]);
    // A bot check often comes with a 503. A shop that is only down says that it didn't open.
    asked = [];
    expect(await read(() => new Response("<title>Just a moment...</title><h1>Checking your browser</h1>", { status: 503, headers: { "content-type": "text/html" } }))).toEqual({ refused: LISTING_REFUSED });
    expect(asked).toEqual([ROBOTS, PAGE]);
    expect((await read(() => new Response("<h1>We are back soon</h1>", { status: 503, headers: { "content-type": "text/html" } })) as { refused: string }).refused).toMatch(/^That page didn’t open/);
    asked = []; answers[ROBOTS] = () => new Response("User-agent: *\nDisallow: /", { headers: { "content-type": "text/plain" } });
    expect(await read(() => html(""))).toEqual({ refused: LISTING_REFUSED });
    expect(asked).toEqual([ROBOTS]);
  });
  test("a page with nothing to read, one that didn't open, one too large and another kind of file say so plainly", async () => {
    expect(NO_LISTING).toBe("That page has nothing climbOS can read as a listing. Type it in instead.");
    expect(await read(() => html("<h1>Hello</h1>", "<title>Hello</title>"))).toEqual({ refused: NO_LISTING });
    expect(await read(() => new Response("x", { headers: { "content-type": "application/pdf" } }))).toEqual({ refused: NO_LISTING });
    expect(await read(() => new Response("", { status: 500 }))).toEqual({ refused: "That page didn’t open. Check the address, or type the listing in." });
    let given = 0;
    const endless = () => new Response(new ReadableStream({ pull(c) { given += 65_536; c.enqueue(new Uint8Array(65_536)); if (given >= 30 * 1024 * 1024) c.close(); } }), { headers: { "content-type": "text/html" } });
    expect(await read(endless)).toEqual({ refused: "That page is too large to read. Type the listing in instead." });
    expect(given).toBeLessThan(4 * 1024 * 1024);
  });
  test("a private address, and a redirect to one, are never opened", async () => {
    for (const at of ["http://127.0.0.1/app", "http://localhost:3000", "http://169.254.169.254/latest", "ftp://x.example/a", "no address"]) expect(await readListing(at, signal())).toHaveProperty("refused");
    expect(asked).toEqual([]);
    lookup.mockImplementation(async (host) => [{ address: host === "inside.example" ? "10.0.0.7" : "93.184.216.34", family: 4 }]);
    for (const to of ["http://127.0.0.1/admin", "https://inside.example/"]) { asked = []; expect(await read(() => new Response(null, { status: 302, headers: { location: to } }))).toHaveProperty("refused"); expect(asked.filter((a) => a.startsWith(to))).toEqual([]); }
  });
  test("a redirect goes on only where that site's robots.txt lets it", async () => {
    const to = "https://other.example/app";
    answers["https://other.example/robots.txt"] = () => new Response("User-agent: *\nDisallow: /app", { headers: { "content-type": "text/plain" } });
    answers[to] = () => html("", ld(app));
    expect(await read(() => new Response(null, { status: 301, headers: { location: to } }))).toEqual({ refused: LISTING_REFUSED });
    expect(asked).toEqual([ROBOTS, PAGE, "https://other.example/robots.txt"]);
  });
  test("closing the form stops the reading", async () => {
    const stop = new AbortController();
    vi.stubGlobal("fetch", (_url: string, o: RequestInit) => new Promise((_, no) => { if (o.signal!.aborted) no(o.signal!.reason); o.signal!.addEventListener("abort", () => no(o.signal!.reason)); }));
    const said = readListing(PAGE, stop.signal);
    stop.abort();
    expect(await said).toHaveProperty("refused");
  });
  test("the form's action starts and stores nothing, and is for people who can start tests", async () => {
    const { custom } = await import("./actions"), ask = { token: "t", request: new Request("https://climbos.test") } as never;
    answers[PAGE] = () => html("", ld(app));
    vi.mocked(cloud).mockClear();
    expect(await custom["listing.read"](ask, { team: "team1" as never, address: PAGE })).toMatchObject({ name: "Larkfield: Meal Planner" });
    expect(vi.mocked(cloud).mock.calls.map(([name]) => name)).toEqual(["teams.get"]);
    vi.mocked(cloud).mockResolvedValueOnce({ role: "viewer" } as never); asked = [];
    await expect(custom["listing.read"](ask, { team: "team1" as never, address: PAGE })).rejects.toThrow("Viewers can’t start tests. Ask a member to do it.");
    expect(asked).toEqual([]);
  });
});
