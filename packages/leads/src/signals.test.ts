// Buying signals: job boards (detection, the four public APIs, summaries,
// when hiring is news) and website change detection. No network: every
// request goes to an injected fetch.
import { describe, expect, it } from "vitest";
import {
  describeHiring,
  detectAtsBoards,
  fetchHiring,
  findHiring,
  hiringSignal,
  LEVER_PAGE,
  parseAshby,
  parseGreenhouse,
  parseLever,
  parseWorkable,
  summariseJobs,
  type HiringSummary,
} from "./hiring";
import { changeSnippet, hashBasis, hashText, normalisePageText, pageChangeSignal, snapshotSite } from "./watch";
import { enrichFromWebsite, watchPagesFromLinks } from "./website";
import { fakeFetch } from "./test-helpers";

const json = (body: unknown, status = 200) => ({ status, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const AT = "2026-11-29T10:00:00.000Z";
const now = () => new Date(AT);

describe("detectAtsBoards", () => {
  it("finds Greenhouse, Lever, Ashby and Workable boards in links, embeds and scripts", () => {
    const html = `
      <a href="https://boards.greenhouse.io/acme">Jobs</a>
      <script src="https://boards.greenhouse.io/embed/job_board/js?for=acmeembed"></script>
      <iframe src="https://job-boards.greenhouse.io/embed/job_board?utm=x&amp;for=acmeiframe"></iframe>
      <a href="https://jobs.lever.co/leverco/abc-123">Role</a>
      <a href="https://jobs.eu.lever.co/eurolever">EU</a>
      <a href="https://jobs.ashbyhq.com/Ashby%20Co">Ashby</a>
      <a href="https://apply.workable.com/workco/j/ABC123/">Workable</a>
      <script>{"careers":"https:\\/\\/jobs.lever.co\\/escaped"}</script>`;
    const boards = detectAtsBoards(html);
    expect(boards.map((b) => `${b.provider}:${b.token}`)).toEqual([
      "greenhouse:acme",
      "greenhouse:acmeembed",
      "greenhouse:acmeiframe",
      "lever:leverco",
      "lever:eurolever",
      "ashby:Ashby Co",
      "workable:workco",
      "lever:escaped",
    ]);
    expect(boards.find((b) => b.token === "eurolever")).toMatchObject({ region: "eu", url: "https://jobs.eu.lever.co/eurolever" });
    expect(boards[0]!.url).toBe("https://job-boards.greenhouse.io/acme");
  });

  it("ignores reserved paths, look-alike hosts and repeats", () => {
    const html = `<a href="https://boards.greenhouse.io/embed">x</a><a href="https://notboards.greenhouse.io.evil.com/x">y</a>
      <a href="https://myjobs.lever.co/fake">z</a><a href="https://jobs.lever.co/acme">1</a><a href="https://jobs.lever.co/ACME/2">2</a>`;
    expect(detectAtsBoards(html).map((b) => b.token)).toEqual(["acme"]);
  });
});

describe("job board parsers", () => {
  it("reads Greenhouse jobs and names departments from the departments endpoint", () => {
    const jobs = { jobs: [{ id: 1, title: "Engineer", location: { name: "London" } }, { id: 2, title: "Designer", location: { name: "Remote" } }, { id: 3, title: "" }], meta: { total: 3 } };
    const depts = { departments: [{ id: 9, name: "Engineering", jobs: [{ id: 1 }] }, { id: 10, name: "No Department", jobs: [{ id: 2 }] }] };
    expect(parseGreenhouse(jobs, depts)).toEqual([
      { title: "Engineer", department: "Engineering", location: "London" },
      { title: "Designer", department: null, location: "Remote" },
    ]);
    expect(parseGreenhouse({ nope: true })).toEqual([]);
  });

  it("reads Lever, Ashby (listed only) and Workable postings", () => {
    expect(parseLever([{ text: "AE", categories: { team: "Sales", location: "NYC" } }, { text: "PM", categories: { department: "Product", team: "Core" } }])).toEqual([
      { title: "AE", department: "Sales", location: "NYC" },
      { title: "PM", department: "Product", location: null },
    ]);
    expect(parseAshby({ jobs: [{ title: " Security Engineer", department: "Engineering", location: "New York, NY (HQ)", isListed: true }, { title: "Hidden", isListed: false }] })).toEqual([
      { title: "Security Engineer", department: "Engineering", location: "New York, NY (HQ)" },
    ]);
    expect(parseWorkable({ name: "W", jobs: [{ title: "Chef", department: "Kitchen", city: "Leeds", country: "United Kingdom" }, { title: "Writer", telecommuting: true }] })).toEqual([
      { title: "Chef", department: "Kitchen", location: "Leeds, United Kingdom" },
      { title: "Writer", department: null, location: "Remote" },
    ]);
  });

  it("summarises counts, top departments, titles and locations", () => {
    const jobs = [
      { title: "Engineer", department: "Engineering", location: "London" },
      { title: "Engineer", department: "Engineering", location: "Remote" },
      { title: "AE", department: "Sales", location: "London" },
    ];
    const s = summariseJobs(jobs, { provider: "lever", token: "x", url: "https://jobs.lever.co/x" }, AT);
    expect(s).toEqual({
      provider: "lever",
      board_url: "https://jobs.lever.co/x",
      open_roles: 3,
      more: false,
      departments: [{ name: "Engineering", count: 2 }, { name: "Sales", count: 1 }],
      titles: ["Engineer", "AE"],
      locations: [{ name: "London", count: 2 }, { name: "Remote", count: 1 }],
      cities: ["London", "Remote"],
      checked_at: AT,
    });
    expect(describeHiring(s)).toBe("3 open roles on Lever (Engineering, Sales).");
  });
});

describe("fetchHiring", () => {
  it("calls each provider's public API (trusted, fixed hosts) and treats 404 as no board", async () => {
    const { fetch, calls } = fakeFetch({
      "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": json({ jobs: [{ id: 1, title: "Engineer", location: { name: "Leeds" } }] }),
      "https://boards-api.greenhouse.io/v1/boards/acme/departments": json({ departments: [{ name: "Engineering", jobs: [{ id: 1 }] }] }),
      [`https://api.eu.lever.co/v0/postings/eu?mode=json&limit=${LEVER_PAGE}`]: json(Array.from({ length: LEVER_PAGE }, (_, i) => ({ text: `Role ${i}` }))),
      "https://api.ashbyhq.com/posting-api/job-board/Ashby%20Co": json({ jobs: [] }),
      "https://apply.workable.com/api/v1/widget/accounts/workco": json({ jobs: [{ title: "Chef" }] }),
    });
    const gh = await fetchHiring({ provider: "greenhouse", token: "acme", url: "https://job-boards.greenhouse.io/acme" }, { fetch, now });
    expect(gh).toMatchObject({ open_roles: 1, departments: [{ name: "Engineering", count: 1 }], locations: [{ name: "Leeds", count: 1 }] });
    const lever = await fetchHiring({ provider: "lever", token: "eu", url: "https://jobs.eu.lever.co/eu", region: "eu" }, { fetch, now });
    expect(lever).toMatchObject({ open_roles: LEVER_PAGE, more: true });
    expect(describeHiring(lever!)).toMatch(/^250\+ open roles on Lever/);
    expect(await fetchHiring({ provider: "ashby", token: "Ashby Co", url: "x" }, { fetch, now })).toMatchObject({ open_roles: 0 });
    expect(await fetchHiring({ provider: "workable", token: "workco", url: "x" }, { fetch, now })).toMatchObject({ open_roles: 1, titles: ["Chef"] });
    expect(await fetchHiring({ provider: "lever", token: "gone", url: "x" }, { fetch, now })).toBeNull();
    expect(calls.every((c) => c.headers["user-agent"]?.startsWith("ClimbosBot/"))).toBe(true);
  });

  it("throws on server errors and unreadable bodies; findHiring falls through to the next board", async () => {
    const { fetch } = fakeFetch({
      "https://api.ashbyhq.com/posting-api/job-board/broken": { status: 500, body: "oops" },
      "https://api.ashbyhq.com/posting-api/job-board/garbled": { status: 200, body: "{not json" },
      "https://apply.workable.com/api/v1/widget/accounts/second": json({ jobs: [{ title: "Barista" }] }),
    });
    await expect(fetchHiring({ provider: "ashby", token: "broken", url: "x" }, { fetch })).rejects.toThrow(/answered 500/);
    await expect(fetchHiring({ provider: "ashby", token: "garbled", url: "x" }, { fetch })).rejects.toThrow(/couldn't be read/);
    const h = await findHiring([{ provider: "lever", token: "missing", url: "x" }, { provider: "workable", token: "second", url: "y" }], { fetch, now });
    expect(h).toMatchObject({ provider: "workable", open_roles: 1 });
  });
});

describe("hiringSignal", () => {
  const h = (n: number): HiringSummary => ({ provider: "greenhouse", board_url: "https://job-boards.greenhouse.io/a", open_roles: n, more: false, departments: [{ name: "Sales", count: n }], titles: ["AE"], locations: [], checked_at: AT });
  it("is news when a company starts hiring or clearly hires more", () => {
    expect(hiringSignal(undefined, h(4))).toMatchObject({ kind: "hiring", title: "Hiring: 4 open roles on Greenhouse (Sales)", detail: { open_roles: 4, previous_open_roles: null } });
    expect(hiringSignal(h(0), h(1))?.title).toBe("Hiring: 1 open role on Greenhouse (Sales)");
    expect(hiringSignal(h(10), h(13))).toMatchObject({ title: "Hiring more: 13 open roles, up from 10", detail: { previous_open_roles: 10 } });
  });
  it("is quiet for small changes, fewer roles and no board", () => {
    expect(hiringSignal(h(10), h(12))).toBeNull();
    expect(hiringSignal(h(10), h(3))).toBeNull();
    expect(hiringSignal(h(3), null)).toBeNull();
    expect(hiringSignal(null, h(0))).toBeNull();
  });
});

describe("website change detection", () => {
  it("normalises to visible text without scripts, years and random tokens", () => {
    const html = `<html><head><title>T</title><style>.a{}</style></head><body><script>var x=1</script>
      <h1>Plans&nbsp;&amp; pricing</h1><p>Basic   £10</p><noscript>enable js</noscript>
      <footer>© 2024-2026 Acme · build a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8</footer></body></html>`;
    expect(normalisePageText(html)).toBe("Plans & pricing Basic £10 © Acme · build");
    expect(hashBasis("home", "Open 7 days")).toBe("Open # days");
    expect(hashBasis("pricing", "£10")).toBe("£10");
    expect(hashText("a")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("shows what changed with a little context, and ignores tiny edits", () => {
    const before = "Plans and pricing. Basic £10 a month. Pro £25 a month. Contact sales for more.";
    const after = "Plans and pricing. Basic £12 a month. Pro £30 a month, billed yearly. Contact sales for more.";
    const s = changeSnippet(before, after, { context: 10 });
    expect(s).toEqual({ before: "…. Basic £10 a month. Pro £25 a month. Contact…", after: "…. Basic £12 a month. Pro £30 a month, billed yearly. Contact…" });
    expect(changeSnippet("Hello there", "Hello there!")).toBeNull();
  });

  it("signals a changed page, not a first snapshot or a trivial edit", () => {
    const next = (content: string, kind: "pricing" | "home" = "pricing") => ({ kind, url: "https://acme.test/pricing", content, hash: hashText(hashBasis(kind, content)) });
    const old = "Basic £10 a month. Pro £25 a month.";
    expect(pageChangeSignal(undefined, next(old))).toBeNull();
    expect(pageChangeSignal({ hash: hashText(old), content: old }, next(old))).toBeNull();
    const changed = pageChangeSignal({ hash: hashText(old), content: old }, next("Basic £15 a month. Pro £35 a month."));
    expect(changed).toMatchObject({ kind: "website_change", title: "Pricing page changed", detail: { page: "pricing", url: "https://acme.test/pricing", before: expect.stringContaining("£10"), after: expect.stringContaining("£15") } });
    const home = "Welcome to Acme, the friendly bakery.";
    expect(pageChangeSignal({ hash: hashText(home), content: home }, next("Welcome to Acme, the friendly bakery!", "home"))).toBeNull();
  });

  it("snapshots home, pricing and careers politely and lists the job boards they link", async () => {
    const waits: number[] = [];
    const { fetch, calls } = fakeFetch({
      "https://acme.test/robots.txt": { body: "User-agent: *\nDisallow: /private\nCrawl-delay: 1.5", headers: { "content-type": "text/plain" } },
      "https://acme.test/": { body: `<html><body><h1>Acme</h1><a href="/pricing">Pricing</a><a href="/careers">Careers</a><a href="/private/x">Secret</a></body></html>` },
      "https://acme.test/pricing": { body: "<html><body><p>Basic £10</p></body></html>" },
      "https://acme.test/careers": { body: `<html><body><p>Join us</p><a href="https://jobs.lever.co/acme">Open roles</a></body></html>` },
    });
    const snap = await snapshotSite("acme.test", { fetch, sleep: async (ms) => void waits.push(ms) });
    expect(snap.pages.map((p) => [p.kind, p.url, p.content])).toEqual([
      ["home", "https://acme.test/", "Acme Pricing Careers Secret"],
      ["pricing", "https://acme.test/pricing", "Basic £10"],
      ["careers", "https://acme.test/careers", "Join us Open roles"],
    ]);
    expect(snap.boards).toEqual([{ provider: "lever", token: "acme", url: "https://jobs.lever.co/acme" }]);
    expect(waits).toEqual([1500, 1500]); // robots.txt asked for 1.5 s between pages
    expect(calls.map((c) => c.url)).not.toContain("https://acme.test/private/x");
  });

  it("reads nothing when robots.txt disallows the site", async () => {
    const { fetch, calls } = fakeFetch({ "https://acme.test/robots.txt": { body: "User-agent: *\nDisallow: /", headers: { "content-type": "text/plain" } } });
    expect((await snapshotSite("https://acme.test", { fetch, sleep: async () => {} })).pages).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});

describe("website reader: job boards and watched pages", () => {
  it("records job boards and the careers and pricing pages, reading the careers page when the homepage links no board", async () => {
    const { fetch } = fakeFetch({
      "https://shop.test/robots.txt": { status: 404 },
      "https://shop.test/": { body: `<html><body><a href="/plans">Plans</a><a href="/work-with-us">Work with us</a><a href="/contact">Contact</a></body></html>` },
      "https://shop.test/work-with-us": { body: `<html><body><iframe src="https://boards.greenhouse.io/embed/job_board?for=shopco"></iframe></body></html>` },
    });
    const facts = await enrichFromWebsite("https://shop.test", { fetch, maxPages: 8 });
    expect(facts.pricingPage).toBe("https://shop.test/plans");
    expect(facts.careersPage).toBe("https://shop.test/work-with-us");
    expect(facts.atsBoards).toEqual([{ provider: "greenhouse", token: "shopco", url: "https://job-boards.greenhouse.io/shopco" }]);
  });

  it("picks watch pages by path or link text, on the same site only", () => {
    const home = new URL("https://acme.test/");
    const links = [
      { href: "https://other.test/pricing", text: "Pricing" },
      { href: "https://acme.test/our-fees", text: "Fees" },
      { href: "https://www.acme.test/team/jobs", text: "x" },
    ];
    expect(watchPagesFromLinks(links, home)).toEqual({ pricing: "https://acme.test/our-fees", careers: "https://acme.test/team/jobs", team: null, about: null });
  });
});
