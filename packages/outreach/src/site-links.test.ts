// Click ids on links to the team's own websites (docs/site-intent.md): only
// tracked links, only to the team's site domains, the same id the database
// derives (public.site_click_id).
import { describe, expect, it } from "vitest";
import { readTrackingToken, rewriteLinks, siteClickId, tagSiteLink } from "./tracking";

describe("site click ids", () => {
  it("tags links to the team's domains and their subdomains only", () => {
    const cid = siteClickId("<m1@x>");
    expect(cid).toMatch(/^[a-f0-9]{24}$/);
    expect(tagSiteLink("https://www.acme.test/pricing?plan=pro#top", ["acme.test"], cid)).toBe(`https://www.acme.test/pricing?plan=pro&climbos_cid=${cid}#top`);
    expect(tagSiteLink("https://acme.test.evil.example/", ["acme.test"], cid)).toBe("https://acme.test.evil.example/");
    expect(tagSiteLink("not a url", ["acme.test"], cid)).toBe("not a url");
  });

  it("puts the tagged link inside the signed tracking token", () => {
    const secret = "s".repeat(32);
    const body = rewriteLinks("See https://acme.test/pricing and https://other.example/x", { secret, messageId: "<m1@x>", base: "https://t.example", keep: () => false, siteDomains: ["acme.test"] });
    const urls = [...body.matchAll(/\/t\/c\/([^\s]+)/g)].map((m) => readTrackingToken(secret, m[1]!)!.url);
    expect(urls).toEqual([`https://acme.test/pricing?climbos_cid=${siteClickId("<m1@x>")}`, "https://other.example/x"]);
  });
});
