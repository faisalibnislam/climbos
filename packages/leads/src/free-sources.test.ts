// The free public sources of plan stage 2c: DNS records, phone checks, blog
// and press feeds, the Wayback Machine and crt.sh, and how enrichment uses
// them. Recorded answers (fixtures/sources: DNS records, a crt.sh answer and a
// CDX history recorded from the live services on 2026-12-01) and fakes; no
// network.
import { describe, expect, it } from "vitest";
import { runCompanySources, siteInfoFromFacts, type SiteInfo } from "./company-sources";
import { crtShSignals, crtShState, parseCrtSh, readCrtSh, subdomainMeaning } from "./crtsh";
import { detectDnsTools, dnsToolSignals, mergeDnsTech, readDnsTools, spfDomains, type DnsResolver } from "./dns-tools";
import { discoverFeeds, feedLinksFromHtml, feedSignals, feedState, parseFeed, readFeed } from "./feeds";
import { enrichCompanyPeople } from "./people";
import { planEnrichmentWrite } from "./persist";
import { checkPhone, checkPhones, describePhoneCheck, phoneRegion } from "./phones";
import { memorySourceCache } from "./source-cache";
import { fakeFetch, fixture } from "./test-helpers";
import type { WebsiteFacts } from "./types";
import { extractPage } from "./extract";
import { watchPagesFromLinks } from "./website";
import { cdxUrl, parseCdx, readWayback, summariseCaptures, WaybackRefusedError, waybackSignals } from "./wayback";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const recorded = JSON.parse(fixture("sources/dns-records.json")) as Record<string, { txt: string[][]; mx: { exchange: string; priority: number }[] }>;
const resolverFor = (data: typeof recorded, calls: string[] = []): DnsResolver => ({
  resolveTxt: async (d) => {
    calls.push(`txt:${d}`);
    if (!data[d]) throw Object.assign(new Error("no data"), { code: "ENOTFOUND" });
    return data[d]!.txt;
  },
  resolveMx: async (d) => {
    calls.push(`mx:${d}`);
    if (!data[d]) throw Object.assign(new Error("no data"), { code: "ENOTFOUND" });
    return data[d]!.mx;
  },
});

describe("DNS records", () => {
  it("reads the tools in SPF includes, verification TXT records and MX hosts (recorded records)", () => {
    const flat = (d: string) => ({ txt: recorded[d]!.txt.map((c) => c.join("")), mx: recorded[d]!.mx.map((m) => m.exchange) });
    expect(detectDnsTools(flat("plausible.io")).map((t) => t.name)).toEqual(["Ahrefs", "Google Search Console", "Help Scout", "HEY for Domains"]);
    const basecamp = detectDnsTools(flat("basecamp.com"));
    expect(basecamp.map((t) => t.name)).toEqual(["1Password", "Atlassian", "Google Search Console", "Mailchimp", "Microsoft 365", "Zoom"]);
    expect(basecamp.find((t) => t.name === "Mailchimp")).toMatchObject({ group: "email", evidence: "SPF include:servers.mcsv.net" });
    // The evidence names the record, never the verification token in it.
    expect(basecamp.find((t) => t.name === "Zoom")!.evidence).toBe("TXT ZOOM_verify");
    expect(basecamp.every((t) => !/[A-Za-z0-9]{16}/.test(t.evidence))).toBe(true);
  });

  it("parses SPF terms (include, redirect, qualifiers) and ignores other TXT records", () => {
    expect(spfDomains(["v=spf1 ip4:1.2.3.4 include:_spf.google.com ~include:sendgrid.net redirect=_spf.salesforce.com -all", "google-site-verification=x"])).toEqual([
      "_spf.google.com",
      "sendgrid.net",
      "_spf.salesforce.com",
    ]);
    const tools = detectDnsTools({ txt: ["v=spf1 include:123456.spf04.hubspotemail.net include:mail.zendesk.com -all", "facebook-domain-verification=abc", "docusign=1-2-3", "stripe-verification=xyz"], mx: ["aspmx.l.google.com"] });
    expect(tools.map((t) => [t.name, t.evidence])).toEqual([
      ["DocuSign", "TXT docusign"],
      ["Google Workspace", "MX aspmx.l.google.com"],
      ["HubSpot", "SPF include:123456.spf04.hubspotemail.net"],
      ["Meta Business", "TXT facebook-domain-verification"],
      ["Stripe", "TXT stripe-verification"],
      ["Zendesk", "SPF include:mail.zendesk.com"],
    ]);
  });

  it("caches a reading for a day, treats a missing domain as no records and a timeout as a failure", async () => {
    const calls: string[] = [];
    const cache = memorySourceCache(() => NOW);
    const first = await readDnsTools("https://www.basecamp.com/pricing", { resolver: resolverFor(recorded, calls), cache });
    expect(first).toMatchObject({ domain: "basecamp.com", cached: false });
    const again = await readDnsTools("basecamp.com", { resolver: resolverFor(recorded, calls), cache });
    expect(again.cached).toBe(true);
    expect(calls).toEqual(["txt:basecamp.com", "mx:basecamp.com"]);
    expect((await readDnsTools("nothing-here.test", { resolver: resolverFor(recorded) })).tools).toEqual([]);
    const slow: DnsResolver = { resolveTxt: async () => Promise.reject(Object.assign(new Error("t"), { code: "ETIMEOUT" })), resolveMx: async () => [] };
    await expect(readDnsTools("slow.test", { resolver: slow })).rejects.toThrow(/DNS lookup failed \(ETIMEOUT\)/);
  });

  it("a change in the set is a signal; the first reading is a baseline and an empty answer never stops a tool", () => {
    const at = "2026-12-01T12:00:00Z";
    const tools = detectDnsTools({ txt: ["v=spf1 include:_spf.salesforce.com include:servers.mcsv.net ~all"], mx: [] });
    expect(dnsToolSignals(null, { tools, records: 1 }, { at, domain: "acme.test" })).toEqual([]);
    const signals = dnsToolSignals(["Mailchimp", "Zendesk"], { tools, records: 1 }, { at, domain: "acme.test" });
    expect(signals.map((s) => [s.kind, s.title, s.source, s.dedupeKey])).toEqual([
      ["tool_change", "Started using Salesforce (found in their DNS records)", "dns", "dns:start:salesforce:2026-12-01"],
      ["tool_change", "Stopped using Zendesk (gone from their DNS records)", "dns", "dns:stop:zendesk:2026-12-01"],
    ]);
    expect(dnsToolSignals(["Zendesk"], { tools: [], records: 0 }, { at, domain: "acme.test" })).toEqual([]);
  });

  it("joins the website's tech with source dns, without listing a tool twice", () => {
    const tech = mergeDnsTech(
      [{ name: "WordPress", category: "CMS" }, { name: "HubSpot", category: "CRM" }, { name: "Zoom", category: "Video meetings", source: "dns" }],
      detectDnsTools({ txt: ["v=spf1 include:x.hubspotemail.net include:mail.zendesk.com ~all"], mx: [] }),
    );
    expect(tech).toEqual([
      { name: "WordPress", category: "CMS" },
      { name: "HubSpot", category: "CRM" },
      { name: "Zendesk", category: "Helpdesk", source: "dns" },
    ]);
  });
});

describe("phone numbers", () => {
  it("reads national numbers by the company's country and formats them in E.164 with a display form and type", () => {
    expect(checkPhone("020 7946 0958", "GB")).toEqual({ valid: true, e164: "+442079460958", display: "+44 20 7946 0958", country: "GB", type: "fixed_line" });
    expect(checkPhone("07400 123456", "GB")).toMatchObject({ valid: true, e164: "+447400123456", type: "mobile" });
    expect(checkPhone("(212) 055-0123", "US")).toMatchObject({ valid: false });
    expect(checkPhone("(415) 555-2671", "US")).toMatchObject({ valid: true, e164: "+14155552671", type: "fixed_line_or_mobile" });
    expect(checkPhone("+49 30 901820", null)).toMatchObject({ valid: true, country: "DE", type: "fixed_line" });
    expect(checkPhone("tel:+44 20 7946 0958 ext. 12", "GB")).toMatchObject({ valid: true, e164: "+442079460958", ext: "12" });
    expect(checkPhone("12345", "GB")).toMatchObject({ valid: false });
    expect(checkPhone("020 7946 0958", null)).toMatchObject({ valid: false, reason: "no country to read it by" });
  });

  it("drops invalid numbers and duplicates written two ways, and says what it did", () => {
    const c = checkPhones(["020 7946 0958", "+44 (0)20 7946 0958", "07400 123456", "0000 000000"], "GB");
    expect(c.valid.map((p) => p.e164)).toEqual(["+442079460958", "+447400123456"]);
    expect(c.invalid).toHaveLength(1);
    expect(describePhoneCheck(c)).toBe("3 phones checked: 2 valid (1 landline, 1 mobile), 1 dropped as invalid.");
  });

  it("takes the default region from the company's country, else its domain", () => {
    expect(phoneRegion("United Kingdom")).toBe("GB");
    expect(phoneRegion(null, "acme.co.uk")).toBe("GB");
    expect(phoneRegion(null, "acme.com")).toBeUndefined();
  });
});

describe("blog and press feeds", () => {
  it("finds the feeds a home page links, without comment feeds", () => {
    expect(feedLinksFromHtml(fixture("sources/home-feeds.html"), "https://acme-robotics.test/")).toEqual(["https://acme-robotics.test/blog/feed/", "https://acme-robotics.test/press/atom.xml"]);
  });

  it("the home page's links give the team, about, careers and pricing pages for the archive", () => {
    const page = extractPage(fixture("sources/home-feeds.html"), "https://acme-robotics.test/", null);
    expect(watchPagesFromLinks(page.links, new URL("https://acme-robotics.test/"))).toEqual({
      pricing: "https://acme-robotics.test/pricing",
      careers: "https://acme-robotics.test/careers",
      team: "https://acme-robotics.test/team",
      about: "https://acme-robotics.test/about-us",
    });
  });

  it("parses RSS and Atom: title, link and date per post, newest first", () => {
    const rss = parseFeed(fixture("sources/feed-rss.xml"), "https://acme-robotics.test/blog/feed/")!;
    expect(rss.title).toBe("Acme Robotics Blog");
    expect(rss.posts.map((p) => [p.title, p.published?.slice(0, 10)])).toEqual([
      ["Acme Robotics raises $12M Series A to expand into Europe", "2026-11-24"],
      ["Five tips for cleaner warehouse floors", "2026-11-19"],
      ["We're opening a new office in Manchester", "2026-11-02"],
      ["Acme launches the Sweeper 2", "2026-08-03"],
    ]);
    const atom = parseFeed(fixture("sources/feed-atom.xml"), "https://acme-robotics.test/press/atom.xml")!;
    expect(atom.posts[0]).toEqual({ title: "Acme Robotics appoints Jane Doe as Chief Operating Officer", link: "https://acme-robotics.test/press/new-coo", published: "2026-11-27T10:00:00.000Z" });
    expect(parseFeed("<html><body>Not a feed</body></html>", "https://x.test/feed")).toBeNull();
  });

  it("turns new posts into signals with the news categories; plain blog posts aren't signals", () => {
    const blog = parseFeed(fixture("sources/feed-rss.xml"), "https://acme-robotics.test/blog/feed/")!;
    const press = parseFeed(fixture("sources/feed-atom.xml"), "https://acme-robotics.test/press/atom.xml")!;
    // First reading: only the last two weeks.
    const first = feedSignals([blog, press], null, { now: NOW });
    expect(first.map((s) => [s.kind, s.reason])).toEqual([
      ["funding", "Announced: raised money"],
      ["leadership", "Announced: new leadership"],
      ["news", "Announced on their site"],
    ]);
    expect(first[0]).toMatchObject({ source: "rss", sourceUrl: "https://acme-robotics.test/blog/series-a", eventAt: "2026-11-24T09:00:00.000Z", title: "On their blog: Acme Robotics raises $12M Series A to expand into Europe" });
    expect(first[0]!.dedupeKey).toMatch(/^feed:[0-9a-f]{24}$/);
    // Later: everything since the newest post seen last time.
    const later = feedSignals([blog], { latest: "2026-10-01T00:00:00Z" }, { now: NOW });
    expect(later.map((s) => s.kind)).toEqual(["funding", "expansion"]);
    expect(feedSignals([blog], { latest: "2026-11-24T09:00:00.000Z" }, { now: NOW })).toEqual([]);
    const state = feedState([blog], "2026-12-01T12:00:00Z");
    expect(state).toMatchObject({ feeds: ["https://acme-robotics.test/blog/feed/"], latest: "2026-11-24T09:00:00.000Z" });
    expect(state.recent).toHaveLength(4);
  });

  it("reads feeds through the cache, and tries common paths only where robots.txt allows", async () => {
    const { fetch, calls } = fakeFetch({
      "https://acme-robotics.test/blog/feed/": { body: fixture("sources/feed-rss.xml"), headers: { "content-type": "application/rss+xml" } },
      "https://quiet.test/rss.xml": { body: fixture("sources/feed-atom.xml"), headers: { "content-type": "application/atom+xml" } },
    });
    const cache = memorySourceCache();
    expect((await readFeed("https://acme-robotics.test/blog/feed/", { fetch, cache }))!.posts).toHaveLength(4);
    await readFeed("https://acme-robotics.test/blog/feed/", { fetch, cache });
    expect(calls.filter((c) => c.url.endsWith("/blog/feed/"))).toHaveLength(1);
    const found = await discoverFeeds({ url: "https://quiet.test/", html: "<html><head></head></html>" }, { fetch, cache, isAllowed: (u) => !u.endsWith("/feed") });
    expect(found.map((f) => f.url)).toEqual(["https://quiet.test/rss.xml"]);
    expect(calls.map((c) => c.url)).not.toContain("https://quiet.test/feed");
  });
});

describe("Wayback Machine", () => {
  it("builds a gentle CDX query and summarises a recorded history", () => {
    const u = new URL(cdxUrl("https://plausible.io/about/", NOW));
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ url: "plausible.io/about", output: "json", filter: "statuscode:200", collapse: "timestamp:8", from: "20231202" });
    const h = summariseCaptures("about", "https://plausible.io/about", parseCdx(fixture("sources/cdx-plausible.io-about.json")));
    expect(h).toMatchObject({ captures: 166, first: "2023-12-02T08:59:41Z", last: "2026-11-19T09:15:16Z" });
    // Its copy differs on most captures (changing content): its changes aren't news.
    expect(h.dynamic).toBe(true);
    expect(waybackSignals([h], { now: NOW })).toEqual([]);
  });

  it("signals a recent change, a careers page that appeared and a team page that grew", () => {
    const team = summariseCaptures("team", "https://acme-robotics.test/team", parseCdx(fixture("sources/cdx-team.json")));
    expect(team).toMatchObject({ captures: 6, changes: ["20251115093000", "20261110093000"], dynamic: false });
    expect(team.yearAgo?.timestamp).toBe("20251115093000");
    const careers = summariseCaptures("careers", "https://acme-robotics.test/careers", parseCdx(fixture("sources/cdx-careers-new.json")));
    const signals = waybackSignals([team, careers], { now: NOW, team: { before: 3, after: 7, since: "2025-11-15T09:30:00Z" } });
    expect(signals.map((s) => [s.kind, s.reason, s.dedupeKey])).toEqual([
      ["website_change", "Team page changed", "wayback:team:20261110093000"],
      ["hiring", "Careers page appeared", "wayback:careers_appeared:acme-robotics.test/careers"],
      ["hiring", "Team page grew from 3 to 7 people", "wayback:team_grew:3-7"],
    ]);
    expect(waybackSignals([team], { now: NOW, team: { before: 6, after: 7, since: "2025-11-15T09:30:00Z" } }).map((s) => s.reason)).toEqual(["Team page changed"]);
  });

  it("reads one history per page and one archived copy for the team, cached; a 429 stops it", async () => {
    const teamCdx = cdxUrl("https://acme-robotics.test/team", NOW);
    const { fetch, calls } = fakeFetch({
      [teamCdx]: { body: fixture("sources/cdx-team.json"), headers: { "content-type": "application/json" } },
      "https://web.archive.org/web/20251115093000id_/https://acme-robotics.test/team": { body: fixture("sources/team-then.html") },
    });
    const cache = memorySourceCache();
    const pace: number[] = [];
    const r = await readWayback({ team: "https://acme-robotics.test/team" }, { fetch, cache, now: () => NOW, teamPeopleNow: 7, pace: async () => void pace.push(1) });
    expect(r.team).toEqual({ before: 3, after: 7, since: "2025-11-15T09:30:00Z" });
    expect(calls).toHaveLength(2);
    expect(pace).toHaveLength(2);
    await readWayback({ team: "https://acme-robotics.test/team" }, { fetch, cache, now: () => NOW, teamPeopleNow: 7 });
    expect(calls).toHaveLength(2);
    const busy = fakeFetch({ [cdxUrl("https://acme-robotics.test/pricing", NOW)]: { status: 429 } });
    await expect(readWayback({ pricing: "https://acme-robotics.test/pricing" }, { fetch: busy.fetch, now: () => NOW })).rejects.toBeInstanceOf(WaybackRefusedError);
  });

  it("for a page that differs on every capture, compares archived text instead (two copies, then against the last one)", async () => {
    // Daily captures with a new digest each time: a dynamic page.
    const days = Array.from({ length: 40 }, (_, i) => new Date(NOW - (40 - i) * 86_400_000).toISOString().slice(0, 10).replace(/-/g, "") + "080000");
    const cdx = JSON.stringify([["timestamp", "digest", "statuscode"], ...days.map((t, i) => [t, `D${i}`, "200"])]);
    const page = (price: string, nonce: string) => `<html><body><h1>Pricing</h1><p>Starter ${price} a month</p><script>var n="${nonce}"</script></body></html>`;
    const newest = days[days.length - 1]!;
    const routes: Record<string, { body: string; headers?: Record<string, string> }> = { [cdxUrl("https://acme.test/pricing", NOW)]: { body: cdx, headers: { "content-type": "application/json" } } };
    for (const t of days) routes[`https://web.archive.org/web/${t}id_/https://acme.test/pricing`] = { body: page(t === newest ? "£49" : "£39", t) };
    const { fetch, calls } = fakeFetch(routes);
    const r = await readWayback({ pricing: "https://acme.test/pricing" }, { fetch, now: () => NOW, cache: memorySourceCache() });
    const h = r.histories[0]!;
    expect(h.dynamic).toBe(true);
    expect(h.text).toMatchObject({ at: newest, since: days[days.length - 31] });
    expect(h.text!.changed!.after).toMatch(/£49/);
    // The CDX history, two archived copies, and (their texts differing) the home page archived at each moment, which this archive lacks.
    expect(calls).toHaveLength(5);
    const signals = waybackSignals(r.histories, { now: NOW });
    expect(signals.map((s) => [s.reason, s.dedupeKey])).toEqual([["Pricing page changed", `wayback:pricing:text:${newest}`]]);
    // Next week, compared with the copy compared last time: unchanged text is no signal.
    const next = await readWayback({ pricing: "https://acme.test/pricing" }, { fetch, now: () => NOW, prev: { pages: { pricing: { url: "https://acme.test/pricing", captures: 40, changes: 39, last_change: null, text_at: newest } } } });
    expect(next.histories[0]!.text).toMatchObject({ at: newest, since: newest, changed: null });
  });
});

describe("certificate logs (crt.sh)", () => {
  const names = parseCrtSh(fixture("sources/crtsh-plausible.io.json"), "plausible.io");

  it("lists subdomains with their first certificate date (recorded answer)", () => {
    expect(names.map((n) => n.name)).toContain("status.plausible.io");
    expect(names.find((n) => n.name === "kb.plausible.io")?.first).toBe("2026-10-09T04:43:43.000Z");
    expect(names.every((n) => !n.name.startsWith("*.") && n.name !== "plausible.io")).toBe(true);
  });

  it("only meaningful new names are signals; deeper names are internal", () => {
    expect(subdomainMeaning("shop.acme.test", "acme.test")?.kind).toBe("expansion");
    expect(subdomainMeaning("careers.acme.test", "acme.test")?.kind).toBe("hiring");
    expect(subdomainMeaning("api.staging.acme.test", "acme.test")).toBeNull();
    expect(subdomainMeaning("websocket.acme.test", "acme.test")).toBeNull();
    // First look: names first certified in the last 30 days only (none here are that new and meaningful).
    expect(crtShSignals(names, null, { domain: "plausible.io", now: NOW })).toEqual([]);
    const later = crtShSignals([...names, { name: "shop.plausible.io", first: "2026-11-28T00:00:00.000Z" }], crtShState(names, null, "2026-11-20T00:00:00Z"), { domain: "plausible.io", now: NOW });
    expect(later.map((s) => [s.kind, s.reason, s.dedupeKey])).toEqual([["expansion", "New subdomain: shop.plausible.io", "crtsh:shop.plausible.io"]]);
  });

  it("retries a busy crt.sh with growing waits, caches the answer, and remembers a failure for an hour", async () => {
    let n = 0;
    const url = "https://crt.sh/?q=%25.plausible.io&output=json&exclude=expired&deduplicate=Y";
    const { fetch, calls } = fakeFetch({ [url]: () => (++n < 2 ? { status: 502 } : { body: fixture("sources/crtsh-plausible.io.json"), headers: { "content-type": "application/json" } }) });
    const waits: number[] = [];
    const cache = memorySourceCache();
    expect(await readCrtSh("plausible.io", { fetch, cache, sleep: async (ms) => void waits.push(ms) })).toHaveLength(names.length);
    expect(waits).toEqual([2_000]);
    await readCrtSh("https://www.plausible.io", { fetch, cache });
    expect(calls).toHaveLength(2);
    const down = fakeFetch({ "https://crt.sh/?q=%25.down.test&output=json&exclude=expired&deduplicate=Y": { status: 503 } });
    await expect(readCrtSh("down.test", { fetch: down.fetch, cache, sleep: async () => {} })).rejects.toThrow(/busy \(503\)/);
    expect(down.calls).toHaveLength(3);
    await expect(readCrtSh("down.test", { fetch: down.fetch, cache, sleep: async () => {} })).rejects.toThrow(/busy/);
    expect(down.calls).toHaveLength(3);
  });

  it("keeps the names seen within the check row's size", () => {
    const many = Array.from({ length: 900 }, (_, i) => ({ name: `host-${i}-with-a-long-name.example-company.test`, first: "2026-01-01T00:00:00Z" }));
    const s = crtShState(many, null, "2026-12-01T00:00:00Z");
    expect(JSON.stringify(s).length).toBeLessThan(13_000);
    expect(s.names[s.names.length - 1]).toBe("host-899-with-a-long-name.example-company.test");
  });
});

describe("the sources together", () => {
  it("runs each switched-on source within its time limit; a failure is logged and keeps its last state", async () => {
    const site: SiteInfo = { domain: "basecamp.com", homeUrl: null, pages: {} };
    const out = await runCompanySources(site, {
      enabled: { dns: true, crtsh: true, feeds: true, wayback: true, gov_contracts: false, github: false, hackernews: false },
      prev: { dns: { tools: ["Mailchimp", "Zoom"], at: "2026-11-01T00:00:00Z" } },
      deps: { resolver: resolverFor(recorded), now: () => NOW, fetch: fakeFetch({}).fetch, crtshRetries: 0, sleep: async () => {} },
    });
    // No home page and no pages: feeds and the archive don't run.
    expect(out.log.map((l) => [l.source, l.ok])).toEqual([
      ["dns", true],
      ["crtsh", false],
    ]);
    expect(out.states.dns).toMatchObject({ tools: ["1Password", "Atlassian", "Google Search Console", "Mailchimp", "Microsoft 365", "Zoom"] });
    expect(out.states.crtsh).toBeUndefined();
    expect(out.signals.map((s) => s.reason)).toEqual(expect.arrayContaining(["Started using Atlassian (Productivity)"]));
    expect(out.dnsTools?.length).toBe(6);
    const slow = await runCompanySources(site, { enabled: { dns: true, crtsh: false, gov_contracts: false, hackernews: false }, prev: {}, deps: { resolver: { resolveTxt: () => new Promise(() => {}), resolveMx: async () => [] } }, limits: { dns: 20 } });
    expect(slow.log[0]).toMatchObject({ source: "dns", ok: false, error: "The DNS lookup took too long; tried again next time." });
  });

  it("enrichment checks phones, adds DNS tools to tech, and saves the sources' signals and state", async () => {
    const facts: WebsiteFacts = {
      url: "https://acme-robotics.co.uk/",
      title: "Acme",
      description: null,
      emails: [],
      phones: [
        { number: "020 7946 0958", foundOn: "https://acme-robotics.co.uk/contact" },
        { number: "07400 123456", foundOn: "https://acme-robotics.co.uk/team" },
        { number: "0000 000000", foundOn: "https://acme-robotics.co.uk/" },
      ],
      socials: [],
      people: [],
      tech: [{ name: "WordPress", category: "CMS" }],
      contactPage: null,
      address: null,
      teamPage: "https://acme-robotics.co.uk/team",
    };
    const seen: SiteInfo[] = [];
    const outcome = await enrichCompanyPeople(
      { name: "Acme Robotics", website: "https://acme-robotics.co.uk", country: "United Kingdom" },
      {
        crawl: async () => structuredClone(facts),
        resolveMx: async () => [],
        sources: async (site) => {
          seen.push(site);
          return {
            log: [{ source: "dns", ok: true, fields: ["tech"], confidence: null, costCredits: 0, ms: 3, note: "Their DNS records show HubSpot." }],
            signals: [{ kind: "tool_change", title: "Started using HubSpot (found in their DNS records)", detail: {}, source: "dns", dedupeKey: "dns:start:hubspot:2026-12-01" }],
            states: { dns: { tools: ["HubSpot"], at: "2026-12-01T12:00:00Z" } },
            dnsTools: [{ name: "HubSpot", category: "CRM", group: "crm", evidence: "SPF include:x.hubspotemail.net" }],
          };
        },
      },
    );
    expect(seen[0]).toMatchObject({ domain: "acme-robotics.co.uk", pages: { team: "https://acme-robotics.co.uk/team" } });
    expect(outcome.facts!.phones.map((p) => [p.number, p.display, p.type])).toEqual([
      ["+442079460958", "+44 20 7946 0958", "fixed_line"],
      ["+447400123456", "+44 7400 123456", "mobile"],
    ]);
    expect(outcome.log.find((l) => l.source === "phones")?.note).toMatch(/^3 phones checked: 2 valid \(1 landline, 1 mobile\), 1 dropped as invalid\./);
    expect(outcome.facts!.tech).toEqual([{ name: "WordPress", category: "CMS" }, { name: "HubSpot", category: "CRM", source: "dns" }]);
    const plan = planEnrichmentWrite({
      company: { name: "Acme Robotics", website: "https://acme-robotics.co.uk", domain: "acme-robotics.co.uk", email: null, phone: null, address: null, city: null, country: "GB", category: null, enrichment: null },
      outcome,
      existingContacts: [],
      profile: { categories: [], locations: [], tech: [], minPeople: null, maxPeople: null },
      at: "2026-12-01T12:00:00Z",
    });
    expect(plan.companyPatch.phone).toBe("+442079460958");
    expect((plan.companyPatch.enrichment as Record<string, unknown>).phone).toMatchObject({ source: "website", display: "+44 20 7946 0958", phone_type: "fixed_line" });
    expect((plan.companyPatch.enrichment as Record<string, unknown>).tech_dns).toMatchObject({ source: "dns" });
    expect(plan.signals.map((s) => s.dedupeKey)).toEqual(["dns:start:hubspot:2026-12-01"]);
    expect(plan.checks).toEqual([{ detector: "dns", state: { tools: ["HubSpot"], at: "2026-12-01T12:00:00Z" } }]);
    expect(plan.summary.phones_found).toBe(2);
    expect(plan.log.map((l) => l.source)).toEqual(expect.arrayContaining(["website", "phones", "dns"]));
  });

  it("site info from what the reader found: team page people counted by page", () => {
    const info = siteInfoFromFacts(
      { url: "https://a.test/", teamPage: "https://a.test/team", people: [{ foundOn: "https://a.test/team/" }, { foundOn: "https://a.test/team" }, { foundOn: "https://a.test/about" }], feeds: ["https://a.test/feed"] },
      "a.test",
    );
    expect(info).toMatchObject({ teamPeopleNow: 2, feeds: ["https://a.test/feed"], pages: { team: "https://a.test/team", about: null } });
  });
});
