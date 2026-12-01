// Plan stage 2c, batch 2: government contracts and grants (USAspending.gov,
// Contracts Finder), a company's public GitHub, Hacker News, and the Wayback
// Machine's text comparison without menus and footers. Every answer here was
// recorded from the live services on 2026-12-01 (fixtures/sources; trimmed to
// the fields read); no network.
import { describe, expect, it } from "vitest";
import { runCompanySources, siteInfoFromFacts, githubLinksIn, type SiteInfo } from "./company-sources";
import { formatAmount, govNameKeys, govSignals, govState, parseContractsFinder, readGovAwards, readUsAwards, sameCompanyName, type GovState } from "./gov-awards";
import { accountIsCompany, githubCandidates, githubSignals, githubState, GitHubLimitError, mergeGithubTech, readGitHub, topLanguages, type GitHubState } from "./github-org";
import { hackerNewsSignals, hackerNewsState, launchName, parseDomainStories, parseHiringPosts, parseNamedLaunches, readHackerNews } from "./hackernews";
import { memorySourceCache } from "./source-cache";
import { fixture, type FakeRoute } from "./test-helpers";
import { compareArchivedText, contentText, parseCdx, summariseCaptures, waybackSignals, withoutSiteWide } from "./wayback";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const json = (name: string) => fixture(`sources/${name}`);

/** A fake fetch that routes on the URL and the request body (the government APIs are POSTs to one URL). */
function router(route: (url: URL, body: string | null) => FakeRoute | undefined) {
  const calls: { url: string; body: string | null }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = typeof init?.body === "string" ? init.body : null;
    calls.push({ url, body });
    const r = route(new URL(url), body);
    if (!r) return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } });
    return new Response(r.body ?? "", { status: r.status ?? 200, headers: { "content-type": "application/json", ...r.headers } });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

// ---------- government contracts and grants ----------

const usaspending = (opts: { recipients?: string } = {}) =>
  router((u, body) => {
    if (u.href === "https://api.usaspending.gov/api/v2/recipient/") {
      const keyword = JSON.parse(body ?? "{}").keyword as string;
      if (opts.recipients) return { body: json(opts.recipients) };
      return { body: json(keyword === "Palantir" ? "usaspending-recipients-palantir.json" : "usaspending-recipients-palantir-technologies.json") };
    }
    if (u.href === "https://api.usaspending.gov/api/v2/search/spending_by_award/") {
      const q = JSON.parse(body ?? "{}");
      expect(q.filters.recipient_search_text).toEqual(["FSY4LVSBGWB7"]);
      return { body: json(q.filters.award_type_codes.includes("A") ? "usaspending-awards-palantir-contracts.json" : "usaspending-awards-palantir-grants.json") };
    }
    if (u.href.startsWith("https://www.contractsfinder.service.gov.uk/")) {
      const keyword = JSON.parse(body ?? "{}").searchCriteria.keyword as string;
      if (keyword === "gocardless") return { body: json("contracts-finder-gocardless.json") };
      if (keyword.startsWith("palantir")) return { body: json("contracts-finder-palantir.json") };
      return { body: '{"hitCount":0,"noticeList":[]}' };
    }
    return undefined;
  });

describe("government contracts and grants: matching", () => {
  it("compares names with punctuation, case and the legal form set aside, never loosely", () => {
    expect(govNameKeys("PALANTIR TECHNOLOGIES INC.")).toEqual({ strict: "palantir technologies inc", base: "palantir technologies" });
    expect(govNameKeys("Palantir Technologies Incorporated").base).toBe("palantir technologies");
    expect(govNameKeys("The Acme Company").base).toBe("acme");
    expect(govNameKeys("PALANTIR.NET, INC.").base).toBe("palantir net");
    // "UK" names another company (a subsidiary), so it stays.
    expect(govNameKeys("PALANTIR TECHNOLOGIES UK, LTD.").base).toBe("palantir technologies uk");
    expect(sameCompanyName(["Palantir Technologies"], "PALANTIR TECHNOLOGIES INC.")).toBe(true);
    expect(sameCompanyName(["Palantir"], "PALANTIR USG INC")).toBe(false);
    expect(sameCompanyName(["Palantir"], "PALANTIR.NET INC")).toBe(false);
    expect(sameCompanyName(["GoCardless"], "Gocardless")).toBe(true);
    expect(sameCompanyName(["AB"], "AB Ltd")).toBe(false); // too short to trust
  });

  it("formats amounts", () => {
    expect(formatAmount(4_899_521.5, "USD")).toBe("$4.9M");
    expect(formatAmount(239_486.8, "GBP")).toBe("£239,487");
    expect(formatAmount(0, "GBP")).toBeNull();
  });
});

describe("USAspending.gov (recorded)", () => {
  it("finds the recipient by name and reads only its own awards (not a sister company's)", async () => {
    const { fetch, calls } = usaspending();
    const r = await readUsAwards({ name: "Palantir Technologies", country: "US" }, null, { fetch, now: () => NOW });
    expect(r.recipient).toEqual({ name: "PALANTIR TECHNOLOGIES INC.", uei: "FSY4LVSBGWB7", match: "exact" });
    // The award search by UEI also returns PALANTIR USG INC's awards: left out.
    expect(r.awards).toHaveLength(6);
    expect(new Set(r.awards.map((a) => a.recipient))).toEqual(new Set(["PALANTIR TECHNOLOGIES INC."]));
    expect(r.awards[0]).toMatchObject({ source: "usaspending", type: "contract", amount: 4899521.5, currency: "USD", agency: "Department of the Treasury", subAgency: "Internal Revenue Service", date: "2026-11-05" });
    expect(calls.map((c) => c.url.split("/v2/")[1])).toEqual(["recipient/", "search/spending_by_award/", "search/spending_by_award/"]);
  });

  it("finds nothing for a name that only resembles recipients (Palantir vs PALANTIR USG, PALANTIR.NET)", async () => {
    const { fetch, calls } = usaspending();
    const r = await readUsAwards({ name: "Palantir", country: "US" }, null, { fetch, now: () => NOW });
    expect(r).toEqual({ recipient: null, awards: [] });
    expect(calls).toHaveLength(1);
  });

  it("reuses an exactly matched UEI instead of searching the name again", async () => {
    const { fetch, calls } = usaspending();
    await readUsAwards({ name: "Palantir Technologies", country: "US" }, { name: "PALANTIR TECHNOLOGIES INC.", uei: "FSY4LVSBGWB7", match: "exact" }, { fetch, now: () => NOW });
    expect(calls.every((c) => c.url.endsWith("spending_by_award/"))).toBe(true);
  });

  it("new awards are budget signals with the amount and agency, each once; a company of unknown country is a probable match", async () => {
    const cache = memorySourceCache(() => NOW);
    const { fetch } = usaspending();
    const first = await readGovAwards({ name: "Palantir Technologies", country: "US" }, null, { fetch, cache, now: () => NOW });
    expect(first.checked).toEqual(["USAspending.gov"]);
    const signals = govSignals(first.awards, null, { now: NOW });
    // First look: awards in the last 90 days, the newest three.
    expect(signals.map((s) => s.title)).toEqual([
      "Won a $4.9M contract from Department of the Treasury (Internal Revenue Service) (USAspending.gov)",
      "Won a $7.3M contract from Department of Transportation (Federal Motor Carrier Safety Administration) (USAspending.gov)",
      "Won a $32.1M contract from Department of Homeland Security (Office of Procurement Operations) (USAspending.gov)",
    ]);
    expect(signals[0]).toMatchObject({ kind: "budget", source: "usaspending", strength: 0.8, eventAt: "2026-11-05T00:00:00.000Z", detail: { amount: 4899521.5, currency: "USD", agency: "Department of the Treasury", match: "exact" } });
    expect(signals[0]!.sourceUrl).toMatch(/^https:\/\/www\.usaspending\.gov\/award\/CONT_AWD_/);
    const state: GovState = govState(first.awards, null, first.us, new Date(NOW).toISOString());
    expect(state).toMatchObject({ us: { uei: "FSY4LVSBGWB7", match: "exact" }, count_12m: 6 });
    expect(govSignals(first.awards, state, { now: NOW })).toEqual([]);

    const unknown = await readGovAwards({ name: "Palantir Technologies" }, null, { fetch, cache, now: () => NOW });
    expect(unknown.checked).toEqual(["USAspending.gov", "Contracts Finder"]);
    const s2 = govSignals(unknown.awards, null, { now: NOW });
    expect(s2[0]!.title).toMatch(/^Probable match: Won a \$4\.9M contract/);
    expect(s2[0]!.strength).toBeLessThan(0.8);
  });

  it("skips a company outside the US and the UK", async () => {
    const { fetch, calls } = usaspending();
    expect(await readGovAwards({ name: "Plausible Insights OÜ", country: "EE" }, null, { fetch })).toEqual({ awards: [], us: undefined, checked: [] });
    expect(calls).toEqual([]);
  });

  it("stops at a refusal or server trouble", async () => {
    const { fetch } = router(() => ({ status: 503, body: "busy" }));
    await expect(readUsAwards({ name: "Palantir Technologies", country: "US" }, null, { fetch })).rejects.toThrow(/USAspending is having trouble \(503\)/);
  });
});

describe("Contracts Finder (recorded)", () => {
  it("counts suppliers whose name is the company's, whatever the legal form and case", () => {
    const awards = parseContractsFinder(JSON.parse(json("contracts-finder-gocardless.json")), { name: "GoCardless", country: "GB" });
    expect(awards.map((a) => [a.recipient, a.amount, a.agency, a.match])).toEqual([
      ["Gocardless", null, "Newcastle City Council", "exact"],
      ["GOCARDLESS LTD", 239486.8, "UK SHARED BUSINESS SERVICES LIMITED", "exact"],
      ["GoCardless Ltd", 112582, "DRIVER & VEHICLE LICENSING AGENCY", "exact"],
      ["GoCardless Ltd", 81700, "London Universities Purchasing Consortium", "exact"],
    ]);
  });

  it("keeps a parent and its UK subsidiary apart", () => {
    const body = JSON.parse(json("contracts-finder-palantir.json"));
    expect(parseContractsFinder(body, { name: "Palantir Technologies", country: "GB" })).toEqual([]);
    const uk = parseContractsFinder(body, { name: "Palantir Technologies UK Limited", country: "GB" });
    expect(uk.map((a) => a.recipient)).toEqual(["Palantir Technologies UK Ltd", "Palantir Technologies UK Ltd", "PALANTIR TECHNOLOGIES UK, LTD."]);
    expect(uk[0]).toMatchObject({ amount: 10093202, currency: "GBP", date: "2026-10-09", agency: "The Police and Crime Commissioner for Cambridgeshire" });
  });

  it("signals new UK awards (none older than 90 days on the first look)", async () => {
    const { fetch } = usaspending();
    const r = await readGovAwards({ name: "Palantir Technologies UK Limited", country: "GB" }, null, { fetch, now: () => NOW });
    expect(r.checked).toEqual(["Contracts Finder"]);
    const s = govSignals(r.awards, null, { now: NOW });
    expect(s.map((x) => x.title)).toEqual(["Won a £10.1M contract from The Police and Crime Commissioner for Cambridgeshire (Contracts Finder)"]);
    expect(s[0]).toMatchObject({ kind: "budget", source: "contracts_finder", dedupeKey: expect.stringMatching(/^contracts_finder:/) });
  });
});

// ---------- GitHub ----------

const github = (opts: { limited?: boolean } = {}) =>
  router((u): FakeRoute | undefined => {
    if (opts.limited) return { status: 403, body: '{"message":"API rate limit exceeded for 1.2.3.4."}', headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor((NOW + 1_800_000) / 1000)) } };
    if (u.pathname === "/users/plausible") return { body: json("github-user-plausible.json"), headers: { "x-ratelimit-remaining": "55" } };
    if (u.pathname === "/users/someone") return { body: JSON.stringify({ login: "someone", type: "User", blog: "https://someone.dev", public_repos: 3 }) };
    if (u.pathname === "/users/plausible/repos") return { body: json("github-repos-plausible.json") };
    const m = /^\/repos\/plausible\/([^/]+)\/contributors$/.exec(u.pathname);
    const links = JSON.parse(json("github-contributors-plausible.json")) as Record<string, string>;
    if (m && links[m[1]!]) return { body: "[{}]", headers: { link: links[m[1]!]! } };
    return undefined;
  });

describe("GitHub (recorded)", () => {
  it("takes accounts from the site's github.com links, profiles first, never github's own pages", () => {
    expect(
      githubCandidates([
        "https://github.com/plausible/analytics",
        "https://github.com/features/actions",
        "https://github.com/someone/library",
        "https://github.com/orgs/acme/repositories",
        "https://github.com/plausible",
        "https://github.com/someone/other",
      ]),
    ).toEqual([
      // Both profiles; plausible is linked twice.
      { login: "plausible", profile: true },
      { login: "acme", profile: true },
      { login: "someone", profile: false },
    ]);
    expect(githubLinksIn([{ href: "https://github.com/plausible" }, { href: "https://example.com" }, { href: "https://docs.github.com/x" }])).toEqual(["https://github.com/plausible"]);
  });

  it("accepts an account whose website is theirs, or a linked profile with their name; a library link alone never", () => {
    const acc = { login: "acme-hq", type: "Organization", name: "Acme", blog: null, publicRepos: 1, url: "" };
    expect(accountIsCompany({ ...acc, blog: "https://www.acme.com" }, { login: "acme-hq", profile: false }, { domain: "acme.com" })).toBe(true);
    expect(accountIsCompany(acc, { login: "acme-hq", profile: true }, { domain: "acme.com", name: "Acme Inc." })).toBe(true);
    expect(accountIsCompany(acc, { login: "acme-hq", profile: false }, { domain: "acme.com", name: "Acme Inc." })).toBe(false);
    expect(accountIsCompany({ ...acc, name: "Someone" }, { login: "acme-hq", profile: true }, { domain: "acme.com", name: "Widgets" })).toBe(false);
  });

  it("reads repositories, top languages, recent activity and contributor counts", async () => {
    const { fetch, calls } = github();
    const r = await readGitHub(["https://github.com/plausible/analytics"], { domain: "plausible.io", name: "Plausible Analytics" }, { fetch, now: () => NOW });
    expect(r).not.toBeNull();
    expect(r!.account).toMatchObject({ login: "plausible", type: "Organization", blog: "https://plausible.io" });
    expect(r!.repos).toBe(14);
    expect(r!.active30).toBe(7);
    expect(r!.languages[0]).toEqual({ name: "Elixir", share: expect.any(Number) });
    expect(r!.languages.map((l) => l.name)).toContain("CSS");
    // Contributors from each Link header's last page: 123, 4 and 166.
    expect(r!.top.map((t) => [t.name, t.contributors])).toEqual([
      ["plausible/analytics", 123],
      ["plausible/community-edition", 4],
      ["plausible/docs", 166],
    ]);
    expect(r!.contributors).toBe(293);
    // One account, one repository list, three contributor counts.
    expect(calls).toHaveLength(5);
    expect(calls.every((c) => c.url.startsWith("https://api.github.com/"))).toBe(true);
  });

  it("finds nothing when the site only links someone else's repository", async () => {
    const { fetch, calls } = github();
    expect(await readGitHub(["https://github.com/someone/library"], { domain: "plausible.io", name: "Plausible" }, { fetch, now: () => NOW })).toBeNull();
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(["/users/someone"]);
  });

  it("signals new repositories, an activity jump and more contributors against the last reading", async () => {
    const { fetch } = github();
    const r = (await readGitHub(["https://github.com/plausible"], { domain: "plausible.io" }, { fetch, now: () => NOW }))!;
    // First look: no repository created in the last 30 days, no history to compare.
    expect(githubSignals(r, null, { now: NOW })).toEqual([]);
    const state = githubState(r, null, "2026-11-24T12:00:00.000Z") as Extract<GitHubState, { login: string }>;
    const prev: GitHubState = { ...state, repos: state.repos.filter((n) => n !== "plausible/prima"), active_30d: 2, contributors: 240 };
    const s = githubSignals(r, prev, { now: Date.parse("2025-10-01T12:00:00Z") });
    expect(s.map((x) => [x.kind, x.title.split(":")[0]])).toEqual([
      ["launch", "New public GitHub repository plausible/prima (created 2025-09-15)"],
      ["expansion", "GitHub activity jumped"],
      ["expansion", "More people contributing on GitHub"],
    ]);
    expect(s[0]).toMatchObject({ source: "github", dedupeKey: "github:repo:plausible/prima", sourceUrl: "https://github.com/plausible/prima" });
  });

  it("remembers GitHub's hourly limit and stops asking until it resets", async () => {
    const cache = memorySourceCache(() => NOW);
    const { fetch, calls } = github({ limited: true });
    await expect(readGitHub(["https://github.com/plausible"], { domain: "plausible.io" }, { fetch, cache, now: () => NOW })).rejects.toThrow(GitHubLimitError);
    await expect(readGitHub(["https://github.com/other"], { domain: "other.io" }, { fetch, cache, now: () => NOW })).rejects.toThrow(/hourly limit reached/);
    expect(calls).toHaveLength(1);
  });

  it("languages join tech with the source github, replacing the last ones", () => {
    expect(topLanguages([{ name: "a", fullName: "x/a", fork: false, archived: false, language: "Go", size: 90, stars: 1, pushedAt: null, createdAt: null, url: "" }, { name: "b", fullName: "x/b", fork: true, archived: false, language: "C", size: 900, stars: 1, pushedAt: null, createdAt: null, url: "" }])).toEqual([{ name: "Go", share: 1 }]);
    const tech = mergeGithubTech([{ name: "React", category: "JavaScript framework" }, { name: "Ruby", category: "Programming language", source: "github" }], [{ name: "Go", category: "Programming language", source: "github" }]);
    expect(tech).toEqual([{ name: "React", category: "JavaScript framework" }, { name: "Go", category: "Programming language", source: "github" }]);
  });
});

// ---------- Hacker News ----------

const hn = (opts: { stories?: string; launch?: string } = {}) =>
  router((u) => {
    if (u.origin !== "https://hn.algolia.com") return undefined;
    const tags = u.searchParams.get("tags") ?? "";
    if (tags === "story" && u.searchParams.get("restrictSearchableAttributes") === "url") return { body: opts.stories ? json(opts.stories) : '{"hits":[]}' };
    if (tags === "launch_hn") return { body: opts.launch ? json(opts.launch) : '{"hits":[]}' };
    if (tags === "story,author_whoishiring") return { body: json("hn-whoishiring.json") };
    if (tags === "comment,story_50338728") return { body: json("hn-hiring-livekit.json") };
    if (tags.startsWith("comment,story_")) return { body: '{"hits":[]}' };
    return undefined;
  });

describe("Hacker News (recorded)", () => {
  it("keeps only stories whose link is on the domain (Algolia also returns lorekit.io for livekit.io)", () => {
    const stories = parseDomainStories(JSON.parse(json("hn-stories-livekit.io.json")), "livekit.io");
    expect(stories.some((s) => s.url?.includes("lorekit"))).toBe(false);
    expect(stories.map((s) => new URL(s.url!).hostname)).toContain("blog.livekit.io");
    expect(stories.filter((s) => s.kind === "show").map((s) => s.title)).toEqual([
      "Show HN: Serverless platform for running voice AI agents",
      "Show HN: Speech-to-speech playground for OpenAI's new Realtime API",
      "Show HN: Clubhouse-style audio room in ~200 LOC",
    ]);
  });

  it("reads a Launch HN post by the company's exact name", () => {
    expect(launchName("Launch HN: Onlook (YC W25) – An open-source developer tool for designers")).toBe("Onlook");
    expect(launchName("Show HN: Plausible – Self-Hosted Google Analytics alternative")).toBe("Plausible");
    const body = JSON.parse(json("hn-launch-onlook.json"));
    expect(parseNamedLaunches(body, ["Onlook Inc."]).map((s) => s.kind)).toEqual(["launch"]);
    expect(parseNamedLaunches(body, ["Onlook Studio"])).toEqual([]);
  });

  it("finds the company's top-level posts in Who is hiring by name or by a link to its domain", () => {
    const thread = { id: "50338728", title: "Ask HN: Who is hiring? (November 2026)" };
    const body = JSON.parse(json("hn-hiring-livekit.json"));
    expect(parseHiringPosts(body, thread, { names: ["LiveKit"], domain: "livekit.io" }).map((p) => p.firstLine)).toEqual([expect.stringMatching(/^LiveKit\| http:\/\/livekit\.io\/ \| VoiceAI/)]);
    // By the link alone (a different name on file).
    expect(parseHiringPosts(body, thread, { names: ["LiveKit Incorporated Holdings"], domain: "livekit.io" })).toHaveLength(1);
    // A reply, or another company's post mentioning them, isn't theirs.
    const other = { hits: [{ objectID: "1", parent_id: 50338728, created_at: "2026-11-05T00:00:00Z", comment_text: "Acme | Engineer | Remote<p>We build on LiveKit." }, { objectID: "2", parent_id: 999, created_at: "2026-11-05T00:00:00Z", comment_text: "LiveKit | still hiring?" }] };
    expect(parseHiringPosts(other, thread, { names: ["LiveKit"], domain: "livekit.io" })).toEqual([]);
  });

  it("new launches and hiring posts become signals, each once", async () => {
    const { fetch, calls } = hn({ stories: "hn-stories-livekit.io.json" });
    const r = await readHackerNews({ domain: "livekit.io", names: ["LiveKit"] }, { fetch, now: () => NOW });
    expect(r.hiring).toHaveLength(1);
    // Stories, Launch HN by name, the hiring threads, and the latest two threads' posts.
    expect(calls).toHaveLength(5);
    const first = hackerNewsSignals(r, null, { now: NOW });
    // First look: only the recent hiring post (the Show HN posts are older than 45 days).
    expect(first.map((s) => [s.kind, s.title])).toEqual([["hiring", expect.stringMatching(/^Hiring on Hacker News \(November 2026\): LiveKit\|/)]]);
    expect(first[0]).toMatchObject({ source: "hackernews", sourceUrl: "https://news.ycombinator.com/item?id=50433727", dedupeKey: "hackernews:50433727" });
    const state = hackerNewsState(r, null, new Date(NOW).toISOString());
    expect(hackerNewsSignals(r, state, { now: NOW })).toEqual([]);
    // Against an earlier reading that hadn't seen them, the Show HN posts are launches; a 5-point story isn't news.
    const later = hackerNewsSignals(r, { seen: [], at: "2024-01-01T00:00:00Z" }, { now: NOW });
    expect(later.map((s) => s.kind)).toEqual(["hiring", "launch", "launch"]);
    expect(later.filter((s) => s.kind === "launch").map((s) => s.title)).toEqual([
      "Showed on Hacker News: Serverless platform for running voice AI agents (1 points)",
      "Showed on Hacker News: Speech-to-speech playground for OpenAI's new Realtime API (10 points)",
    ]);
  });

  it("a popular story linking them is news", () => {
    const body = JSON.parse(json("hn-stories-plausible.io.json"));
    const stories = parseDomainStories(body, "plausible.io");
    const popular = stories.filter((s) => s.points >= 100);
    const signals = hackerNewsSignals({ stories, hiring: [] }, { seen: [], at: "2020-01-01T00:00:00Z" }, { now: NOW });
    expect(signals.length).toBe(Math.min(3, popular.length + stories.filter((s) => s.kind !== "story").length));
    expect(signals.every((s) => s.kind === "news" || s.kind === "launch")).toBe(true);
  });
});

// ---------- the sources together ----------

describe("batch 2 in runCompanySources", () => {
  it("runs government awards, GitHub and Hacker News with the company's name and the site's GitHub links", async () => {
    const gh = github();
    const gov = usaspending();
    const news = hn({ stories: "hn-stories-plausible.io.json" });
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return (url.includes("api.github.com") ? gh : url.includes("algolia") ? news : gov).fetch(input, init);
    }) as typeof globalThis.fetch;
    const site: SiteInfo = siteInfoFromFacts(
      { url: "https://plausible.io/", githubLinks: ["https://github.com/plausible/analytics"], people: [] },
      "plausible.io",
      { name: "Plausible Analytics", country: "EE" },
    );
    const out = await runCompanySources(site, { enabled: { dns: false, feeds: false, wayback: false, crtsh: false }, prev: {}, deps: { fetch, now: () => NOW } });
    expect(out.log.map((l) => [l.source, l.ok])).toEqual([
      ["gov_contracts", true],
      ["github", true],
      ["hackernews", true],
    ]);
    expect(out.log[0]!.note).toBe("Not a US or UK company: no government awards to look up.");
    expect(out.log[1]!.note).toMatch(/^GitHub plausible: 14 public repositories \(Elixir \d+%/);
    expect(out.githubTech?.[0]).toEqual({ name: "Elixir", category: "Programming language", source: "github" });
    expect(out.states.github).toMatchObject({ login: "plausible", active_30d: 7, contributors: 293 });
    expect(out.states.gov_contracts).toMatchObject({ awards: [], count_12m: 0 });
    expect(Array.isArray(out.states.hackernews?.seen)).toBe(true);
  });

  it("skips GitHub without links and government awards without a name", async () => {
    const out = await runCompanySources({ domain: "x.test", homeUrl: null, pages: {} }, { enabled: { dns: false, feeds: false, wayback: false, crtsh: false, hackernews: false }, prev: {}, deps: { fetch: router(() => undefined).fetch } });
    expect(out.log).toEqual([]);
  });
});

// ---------- Wayback Machine: menus and footers ----------

describe("Wayback text without menus and footers (buffer.com, recorded)", () => {
  const before = json("wayback-buffer-pricing-20261029.html");
  const after = json("wayback-buffer-pricing-20261128.html");
  const header = (html: string) => /<header[\s\S]*?<\/header>/.exec(html)![0];
  // The archive's pricing copies of 2026-10-29 (compared last time) and 2026-11-28: the menu lost "Start Page" and gained "MCP", and the Free plan went from 1 to 5 API keys.
  const caps = parseCdx(json("cdx-buffer.com-pricing.json"));
  const history = { ...summariseCaptures("pricing", "https://buffer.com/pricing", caps), dynamic: true };
  const archive = (pages: Record<string, string>) =>
    router((u) => {
      const m = /^\/web\/(\d{14})id_\/(.+)$/.exec(u.pathname);
      if (!m) return undefined;
      const body = pages[`${m[1]}:${m[2]}`];
      return body === undefined ? undefined : { body, headers: { "content-type": "text/html" } };
    });

  it("leaves out nav, header and footer", () => {
    const t = contentText(before).text;
    expect(t).not.toMatch(/Start Page Build a custom link-in-bio page/);
    expect(t).toMatch(/1 API key/);
  });

  it("a menu-only edit is no change; the real pricing edit still is", async () => {
    // Before this fix the comparison reported the menu edit ("Start Page" -> "MCP").
    const navOnly = before.replace(header(before), header(after));
    const { fetch } = archive({ "20261029105802:https://buffer.com/pricing": before, "20261128061653:https://buffer.com/pricing": navOnly });
    const nav = await compareArchivedText(history, caps, "20261029105802", { fetch, now: () => NOW });
    expect(nav).toEqual({ at: "20261128061653", since: "20261029105802", changed: null });
    expect(waybackSignals([{ ...history, text: nav }], { now: NOW })).toEqual([]);

    const real = archive({ "20261029105802:https://buffer.com/pricing": before, "20261128061653:https://buffer.com/pricing": after });
    const text = await compareArchivedText(history, caps, "20261029105802", { fetch: real.fetch, now: () => NOW });
    expect(text?.changed?.before).toMatch(/1 API key /);
    expect(text?.changed?.after).toMatch(/5 API keys /);
    expect(text?.changed?.before).not.toMatch(/Start Page/);
    const signals = waybackSignals([{ ...history, text }], { now: NOW });
    expect(signals.map((s) => s.title)).toEqual(["Pricing page changed (archived copies of 2026-10-29 and 2026-11-28, Wayback Machine)"]);
  });

  it("menus built from plain divs are set aside when the home page archived at the same time has them", async () => {
    // The same recorded menu without its <header> and <nav> tags, and home pages that carry that menu.
    const plain = (html: string) => html.replace(/<(\/?)(header|nav)\b/g, "<$1div");
    const home = (html: string) => `<html><body>${plain(header(html))}<main><h1>Home</h1><p>Plan, publish and analyze.</p></main></body></html>`;
    const navOnly = plain(before.replace(header(before), header(after)));
    const pages = {
      "20261029105802:https://buffer.com/pricing": plain(before),
      "20261128061653:https://buffer.com/pricing": navOnly,
      "20261029105802:https://buffer.com/": home(before),
      "20261128061653:https://buffer.com/": home(after),
    };
    const { fetch, calls } = archive(pages);
    expect(await compareArchivedText(history, caps, "20261029105802", { fetch, now: () => NOW })).toMatchObject({ changed: null });
    expect(calls.map((c) => c.url.replace("https://web.archive.org/web/", ""))).toEqual([
      "20261128061653id_/https://buffer.com/pricing",
      "20261029105802id_/https://buffer.com/pricing",
      "20261128061653id_/https://buffer.com/",
      "20261029105802id_/https://buffer.com/",
    ]);
    // Without the home pages the menu edit would still show.
    const bare = archive({ "20261029105802:https://buffer.com/pricing": plain(before), "20261128061653:https://buffer.com/pricing": navOnly });
    expect((await compareArchivedText(history, caps, "20261029105802", { fetch: bare.fetch, now: () => NOW }))?.changed).not.toBeNull();
  });

  it("never sets aside a repeated list with prices in it", () => {
    const list = (price: string) => `<div><a href="/a">Essentials</a> <a href="/b">Team</a> <a href="/c">Agency</a> <span>from ${price} per month for each channel you connect</span></div>`;
    const page = contentText(`<main>${list("$5")}<p>Plans</p></main>`);
    expect(page.lists).toEqual([]);
    expect(withoutSiteWide(page, contentText(`<main>${list("$5")}</main>`))).toBe(page.text);
    const menu = `<div><a href="/f">Features</a> <a href="/p">Pricing</a> <a href="/b">Blog and all the latest news</a></div>`;
    const withMenu = contentText(`<main>${menu}<p>Plans from $5</p></main>`);
    expect(withoutSiteWide(withMenu, contentText(`<body>${menu}<p>Welcome</p></body>`))).toBe("Plans from $5");
  });
});
