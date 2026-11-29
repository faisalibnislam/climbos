import { describe, expect, it } from "vitest";
import { enrichFromWebsite } from "./index";
import { deobfuscate, normalisePhone, socialFromUrl } from "./extract";
import { isPrivateAddress } from "./http";
import { fakeFetch, fixture } from "./test-helpers";

const SITE = "https://brightsmile.co.uk";

function brightSmile(extra: Record<string, { status?: number; body?: string; headers?: Record<string, string> }> = {}) {
  return fakeFetch({
    "http://brightsmile.co.uk/": { status: 301, headers: { location: `${SITE}/` } },
    "http://brightsmile.co.uk/robots.txt": { status: 301, headers: { location: `${SITE}/robots.txt` } },
    [`${SITE}/robots.txt`]: { body: fixture("robots.txt"), headers: { "content-type": "text/plain" } },
    [`${SITE}/`]: { body: fixture("site-home.html"), headers: { server: "cloudflare", "cf-ray": "8abc-LHR" } },
    [`${SITE}/contact-us`]: { body: fixture("site-contact.html") },
    [`${SITE}/meet-the-team/`]: { body: fixture("site-team.html") },
    [`${SITE}/staff`]: { body: "<html><body>SECRET staff@brightsmile.co.uk</body></html>" },
    ...extra,
  });
}

describe("enrichFromWebsite", () => {
  it("extracts contact routes, people, socials and tech from the company's own site", async () => {
    const { fetch, calls } = brightSmile();
    const facts = await enrichFromWebsite("brightsmile.co.uk", { fetch });

    expect(facts.url).toBe(`${SITE}/`);
    expect(facts.title).toBe("Bright Smile Dental | Family dentist in Bristol");
    expect(facts.description).toBe("Friendly family and cosmetic dentistry on Park Street, Bristol.");
    expect(facts.address).toBe("12 Park Street, Bristol, BS1 5HX, GB");
    expect(facts.contactPage).toBe(`${SITE}/contact-us`);

    const emails = Object.fromEntries(facts.emails.map((e) => [e.address, e]));
    expect(emails["info@brightsmile.co.uk"]).toMatchObject({ kind: "generic", foundOn: `${SITE}/` }); // JSON-LD
    expect(emails["bookings@brightsmile.co.uk"]).toMatchObject({ kind: "generic" }); // [at] [dot]
    expect(emails["office@brightsmile.co.uk"]).toMatchObject({ kind: "generic" }); // Cloudflare-protected
    expect(emails["hello@brightsmile.co.uk"]).toMatchObject({ kind: "generic", foundOn: `${SITE}/contact-us` }); // mailto with query
    expect(emails["priya@brightsmile.co.uk"]).toMatchObject({ kind: "personal" }); // "priya at ... dot co dot uk"
    expect(emails["priya.shah@brightsmile.co.uk"]).toMatchObject({ kind: "personal", foundOn: `${SITE}/meet-the-team/` });
    expect(Object.keys(emails)).not.toContain("you@example.com");
    expect(Object.keys(emails).some((e) => e.includes("png"))).toBe(false);
    expect(Object.keys(emails)).not.toContain("staff@brightsmile.co.uk"); // disallowed page never read
    // generic addresses first
    expect(facts.emails[0]!.kind).toBe("generic");

    const phones = facts.phones.map((p) => p.number);
    expect(phones).toContain("+441174960000");
    expect(phones).toContain("+441174960123");
    expect(phones).not.toContain("+441174960555"); // fax
    expect(phones.some((p) => p.includes("2012"))).toBe(false); // dates are not phones

    expect(facts.socials).toEqual(
      expect.arrayContaining([
        { network: "linkedin", url: "https://www.linkedin.com/company/bright-smile-dental" },
        { network: "facebook", url: "https://www.facebook.com/brightsmilebristol" },
        { network: "instagram", url: "https://www.instagram.com/brightsmilebristol" },
        { network: "x", url: "https://x.com/brightsmilebrs" },
        { network: "youtube", url: "https://www.youtube.com/@brightsmiledental" },
        { network: "tiktok", url: "https://www.tiktok.com/@brightsmile" },
        { network: "linkedin", url: "https://www.linkedin.com/in/priya-shah-example" },
      ]),
    );
    expect(facts.socials.some((s) => /sharer|intent/.test(s.url))).toBe(false);

    const people = Object.fromEntries(facts.people.map((p) => [p.name, p]));
    expect(people["Dr Sarah O'Neill"]).toMatchObject({ role: "Principal Dentist", foundOn: `${SITE}/meet-the-team/` });
    expect(people["Tom Baker"]).toMatchObject({ role: "Hygienist" });
    expect(people["Priya Shah"]).toMatchObject({ role: "Practice Manager" });
    // reviewers in JSON-LD and non-name headings are not people
    expect(Object.keys(people)).not.toContain("Pat Customer");
    expect(Object.keys(people)).not.toContain("Happy Patient");
    expect(Object.keys(people)).not.toContain("Opening Hours");

    const tech = facts.tech.map((t) => t.name);
    expect(tech).toEqual(expect.arrayContaining(["WordPress", "WooCommerce", "Google Analytics", "Meta Pixel", "Calendly", "Cloudflare", "Google Fonts"]));

    // Politeness and guardrails
    const urls = calls.map((c) => c.url);
    expect(urls).not.toContain(`${SITE}/staff`); // robots.txt disallows ClimbosBot
    expect(urls).not.toContain(`${SITE}/blog/whitening-tips`);
    expect(urls.some((u) => /facebook|linkedin|instagram|twitter|x\.com|youtube|tiktok|calendly/.test(u))).toBe(false);
    expect(calls.every((c) => c.headers["user-agent"] === "ClimbosBot/1.0 (+https://climbos.app/bot)")).toBe(true);
    expect(calls.filter((c) => !c.url.endsWith("robots.txt")).length).toBeLessThanOrEqual(6);
  });

  it("respects maxPages", async () => {
    const { fetch, calls } = brightSmile();
    await enrichFromWebsite(`${SITE}/`, { fetch, maxPages: 2 });
    expect(calls.filter((c) => !/(robots\.txt|sitemap\.xml)$/.test(c.url)).map((c) => c.url)).toEqual([`${SITE}/`, `${SITE}/about`]);
  });

  it("returns empty facts when robots.txt disallows the whole site", async () => {
    const { fetch, calls } = fakeFetch({
      "https://closed.example.org/robots.txt": { body: "User-agent: *\nDisallow: /\n", headers: { "content-type": "text/plain" } },
      "https://closed.example.org/": { body: fixture("site-home.html") },
    });
    const facts = await enrichFromWebsite("https://closed.example.org/", { fetch });
    expect(facts.emails).toEqual([]);
    expect(facts.title).toBeNull();
    expect(calls.map((c) => c.url)).toEqual(["https://closed.example.org/robots.txt"]);
  });

  it("treats a 5xx robots.txt as disallow-all and a 404 as allow-all", async () => {
    const down = fakeFetch({ "https://down.example.org/robots.txt": { status: 503 } });
    expect((await enrichFromWebsite("https://down.example.org", { fetch: down.fetch })).title).toBeNull();
    expect(down.calls).toHaveLength(1);

    const open = fakeFetch({ "https://open.example.org/": { body: "<title>Open</title>" } });
    expect((await enrichFromWebsite("https://open.example.org", { fetch: open.fetch })).title).toBe("Open");
  });

  it("blocks private and internal addresses (SSRF)", async () => {
    const { fetch, calls } = fakeFetch({});
    for (const url of [
      "http://127.0.0.1/",
      "http://10.0.0.5/",
      "http://192.168.1.1/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://2130706433/", // 127.0.0.1 as a number
      "http://localhost/",
      "http://printer.local/",
      "http://intranet/",
      "https://example.com:8443/",
      "file:///etc/passwd",
      "https://www.facebook.com/somebusiness",
    ]) {
      await expect(enrichFromWebsite(url, { fetch })).rejects.toThrow();
    }
    expect(calls).toHaveLength(0);
  });

  it("refuses a redirect to an internal address", async () => {
    const { fetch, calls } = fakeFetch({
      "https://evil.example.org/": { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } },
    });
    await expect(enrichFromWebsite("https://evil.example.org/", { fetch })).rejects.toThrow(/Private or internal/);
    expect(calls.map((c) => c.url)).not.toContain("http://169.254.169.254/latest/meta-data/");
  });

  it("skips a sub-page that redirects off-site and caps large bodies", async () => {
    const big = `<html><body><p>${"x".repeat(2_000_000)}</p><a href="mailto:late@acme.example.net">x</a></body></html>`;
    const { fetch } = fakeFetch({
      "https://acme.example.net/": { body: '<title>Acme</title><a href="/contact">Contact</a><a href="/about">About</a>' },
      "https://acme.example.net/contact": { status: 302, headers: { location: "https://other.example.com/contact" } },
      "https://other.example.com/contact": { body: "<a href='mailto:wrong@other.example.com'>x</a>" },
      "https://acme.example.net/about": { body: big },
    });
    const facts = await enrichFromWebsite("https://acme.example.net/", { fetch });
    expect(facts.emails.map((e) => e.address)).toEqual([]);
  });
});

describe("extraction helpers", () => {
  it("de-obfuscates common email disguises", () => {
    expect(deobfuscate("jane [at] acme [dot] com")).toBe("jane@acme.com");
    expect(deobfuscate("jane(at)acme(dot)co(dot)uk")).toBe("jane@acme.co.uk");
    expect(deobfuscate("write to jane at acme dot com today")).toBe("write to jane@acme.com today");
    expect(deobfuscate("meet us at the park")).toBe("meet us at the park");
  });

  it("normalises phones to E.164 where possible", () => {
    expect(normalisePhone("0117 496 0000", "GB")).toBe("+441174960000");
    expect(normalisePhone("+44 (0)117 496 0000", null)).toBe("+441174960000");
    expect(normalisePhone("0044 117 496 0000", null)).toBe("+441174960000");
    expect(normalisePhone("(415) 555-0132", "US")).toBe("+14155550132");
    expect(normalisePhone("1-415-555-0132", "US")).toBe("+14155550132");
    expect(normalisePhone("02 9876 5432", "AU")).toBe("+61298765432");
    expect(normalisePhone("0117 496 0000", null)).toBe("0117 496 0000");
    expect(normalisePhone("12345", "GB")).toBeNull();
  });

  it("keeps only profile links to social networks", () => {
    expect(socialFromUrl("https://uk.linkedin.com/company/acme/?trk=x")).toEqual({ network: "linkedin", url: "https://www.linkedin.com/company/acme" });
    expect(socialFromUrl("https://twitter.com/acme")).toEqual({ network: "x", url: "https://x.com/acme" });
    expect(socialFromUrl("https://www.linkedin.com/shareArticle?url=x")).toBeNull();
    expect(socialFromUrl("https://www.facebook.com/sharer.php?u=x")).toBeNull();
    expect(socialFromUrl("https://www.instagram.com/p/abc123/")).toBeNull();
    expect(socialFromUrl("https://www.youtube.com/watch?v=abc")).toBeNull();
  });

  it("knows private address ranges", () => {
    for (const ip of ["10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.1", "127.0.0.1", "169.254.1.1", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["8.8.8.8", "172.32.0.1", "1.1.1.1", "2606:4700:4700::1111"]) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });
});

describe("page picking", () => {
  it("reads pages the sitemap lists, legal pages last, and skips product pages that only contain 'team'", async () => {
    const site = "https://merchco.co.uk";
    const html = (body: string) => ({ body: `<!doctype html><html><body>${body}</body></html>`, headers: { "content-type": "text/html" } });
    const { fetch, calls } = fakeFetch({
      [`${site}/robots.txt`]: { body: "User-agent: *\nAllow: /\n", headers: { "content-type": "text/plain" } },
      [`${site}/`]: html(`<a href="/team-thrive-bundles">Team bundles</a><a href="/terms-conditions">Terms</a>`),
      [`${site}/sitemap.xml`]: { body: `<urlset><url><loc>${site}/blog/post</loc></url><url><loc>${site}/our-story</loc></url><url><loc>${site}/faq</loc></url></urlset>`, headers: { "content-type": "application/xml" } },
      [`${site}/our-story`]: html("<p>Founded by friends.</p>"),
      [`${site}/terms-conditions`]: html(`<p>Questions? Email <a href="mailto:hello@merchco.co.uk">hello@merchco.co.uk</a></p>`),
      [`${site}/faq`]: html("<p>FAQ</p>"),
    });
    const facts = await enrichFromWebsite(`${site}/`, { fetch });
    const pages = calls.map((c) => c.url).filter((u) => !/(robots\.txt|sitemap\.xml)$/.test(u));
    expect(pages).toEqual([`${site}/`, `${site}/our-story`, `${site}/terms-conditions`, `${site}/faq`]);
    expect(facts.emails.map((e) => e.address)).toEqual(["hello@merchco.co.uk"]);
  });
});

describe("nameFromAddress", () => {
  it("reads names from personal addresses only", async () => {
    const { nameFromAddress } = await import("./people");
    expect(nameFromAddress("kevin@upmerch.com")).toBe("Kevin");
    expect(nameFromAddress("jane.doe@acme.co.uk")).toBe("Jane Doe");
    expect(nameFromAddress("info@acme.co.uk")).toBeNull();
    expect(nameFromAddress("j.doe@acme.co.uk")).toBeNull();
    expect(nameFromAddress("sales2@acme.co.uk")).toBeNull();
  });
});
