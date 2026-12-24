// The New test page for a search ad: the form and its counters, why Start waits, what is sent, the landing page test, and where it may run. Nothing here reaches the cloud.
import { describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { adLength, type Setup } from "@climbos/engine";
import { typeLook, TYPE_TABS } from "@/lib/test-types";
import { blank, type Draft, type DraftSubject } from "./app";
import { afterStart, againOf, macPlays, offersMac, pickType, subjectStart, opened, TypeChooser, waitsForMac } from "./new-test-types";
import { AdForm, adWhy, LinesField, StartState, testsLanding } from "./new-test-ad";
import { subjectWhy } from "./new-test-email";
import { studyAgain } from "./study";
import { retestArgs } from "./problems";

vi.mock("server-only", () => ({}));
const { checkedAd } = await import("@/server/ad-start");

const html = (node: React.ReactElement) => renderToStaticMarkup(node);
const FIELDS = { headlines: "Plumber Within the Hour\nFixed Prices\nOpen All Night", descriptions: "We come out day and night.\nNo call-out fee.", finalUrl: "larkfield.example/emergency" };
const ad = (fields: Record<string, string> = {}, more: Partial<Draft> = {}, title = "emergency plumber"): Draft & { subject: DraftSubject } =>
  ({ ...pickType(blank(), "searchAd"), address: "larkfield.example", subject: { type: "searchAd", title, text: "", files: [], fields: { ...FIELDS, ...fields } }, ...more }) as Draft & { subject: DraftSubject };
const form = (d: Draft, here = false) => html(<AdForm d={d} set={() => {}} here={here} landing={testsLanding(d, here)} />);
const field = (value: string, limit = 30, most = 15) => html(<LinesField label="Headlines" value={value} onChange={() => {}} limit={limit} most={most} note="One per line." />);
const switchOf = (out: string, label: string) => out.match(new RegExp(`<[^>]*aria-label="${label}"[^>]*>`))![0];

/** Every tab of the list, one after another. */
const everyTab = (value: Parameters<typeof TypeChooser>[0]["value"]) => { const out = TYPE_TABS.map((g) => { opened.tab = g.title; return html(<TypeChooser value={value} onChange={() => {}} />); }).join(""); opened.tab = null; return out; };
describe("the type picker", () => {
  test("lists Search ad with the others, and Search ad has its own look", () => {
    const out = everyTab("website");
    for (const name of ["Website", "Page", "Newsletter", "Cold email", "Search ad"]) expect(out).toContain(`>${name}<`);
    expect(typeLook("searchAd")).toMatchObject({ title: "Search ad", note: "Searchers meet it on a results page among other ads", icon: "rectangle-ad" });
  });
});

describe("the search ad form", () => {
  test("shows the search, the ad and the landing page switch, and no website or quick check", () => {
    const out = form(pickType(blank(), "searchAd"));
    for (const label of ["Search term", "Headlines", "Descriptions", "Address the ad opens", "Display path, first part", "Display path, second part", "Business name", "Sitelinks", "Then test the landing page"]) expect(out).toContain(`aria-label="${label}"`);
    for (const label of ["Which website is this for?", "Quick check"]) expect(out).not.toContain(`aria-label="${label}"`);
    for (const text of ["The search<", "The ad<", "What people type before they see your ad.", "3 to 15, one per line. Each searcher sees two or three of them.", "0 of 15", "0 of 4"]) expect(out).toContain(text);
  });

  test("says the landing page test is optional, comes second, takes only those who clicked and runs on climbOS servers", () => {
    expect(form(ad())).toContain("Optional. After the ad test, only the people who clicked go on to the page. Runs on climbOS servers.");
    const on = switchOf(form(ad({}, { landing: true })), "Then test the landing page");
    expect(on).toContain('aria-checked="true"');
    expect(on).not.toContain("data-disabled");
  });

  test("the landing page switch is off and disabled when This Mac or a chat app plays the ad", () => {
    const it = switchOf(form(ad({}, { landing: true }), true), "Then test the landing page");
    expect(it).toContain('aria-checked="false"');
    expect(it).toContain("data-disabled");
    expect(testsLanding(ad({}, { landing: true }), true)).toBe(false);
    expect(testsLanding(ad({}, { landing: true }), false)).toBe(true);
    expect(testsLanding(ad(), false)).toBe(false);
  });
});

describe("the ad templates in the form", () => {
  test("four tiles sit above the search, and the picked one is marked", () => {
    const out = form(pickType(blank(), "searchAd"));
    for (const title of ["Local service", "Online shop", "Software for business", "Quick headline check"]) expect(out).toContain(title);
    expect(out.indexOf("Start from a template")).toBeGreaterThan(-1);
    expect(out.indexOf("Start from a template")).toBeLessThan(out.indexOf("The search<"));
    expect(out).toContain("Sets who searches and how. Your ad stays as typed.");
    expect(out).not.toContain('aria-checked="true"');
    expect(form(ad({}, { template: "ad-online-shop" }))).toContain('aria-checked="true"');
  });
});

describe("the counters", () => {
  test("a pasted block with blank and numbered lines is counted line by line", () => {
    const out = field("1. Fast repairs\r\n\r\n- Open 24/7 \r\n\r\nFixed prices\r\n");
    expect(out).toContain("3 of 15");
    expect(out.match(/<li/g)).toHaveLength(3);
    expect(out).toContain(">Fast repairs<");
    for (const n of ["12/30", "9/30"]) expect(out).toContain(n);
    // The box keeps exactly what was pasted, so typing and input methods are never interrupted.
    expect(out).toContain("1. Fast repairs");
  });

  test("a line past the limit is red, counted the way the free checks count", () => {
    const long = field("x".repeat(31));
    expect(long).toMatch(/class="[^"]*text-red[^"]*"[^>]*>31\/30/);
    expect(field("x".repeat(30))).not.toContain("text-red");
    expect(field("修理サービス")).toContain("12/30");
    expect(field("👍🏽 ok")).toContain("4/30");
    expect(adLength("👍🏽 ok")).toBe(4);
    expect(form(ad({ business: "修理サービス" }))).toContain("12/25");
  });

  test("too many lines are red too, and a huge paste stays short", () => {
    const out = field(Array.from({ length: 2000 }, (_, n) => `Line ${n}`).join("\n"));
    expect(out).toMatch(/text-red[^>]*>2000 of 15/);
    expect(out.match(/<li/g)!.length).toBeLessThan(25);
  });

  test("text in the ad is only ever text", () => {
    expect(field("<script>alert(1)</script>")).not.toContain("<script>");
  });
});

describe("why a search ad test can't start yet", () => {
  const cases: [string, Draft & { subject: DraftSubject }][] = [
    ["Type the search term.", ad({}, {}, "  ")],
    ["Add at least 3 headlines, one per line.", ad({ headlines: "One\n\nTwo" })],
    ["An ad can have at most 15 headlines.", ad({ headlines: Array.from({ length: 16 }, (_, n) => `H ${n}`).join("\n") })],
    ["Add at least 2 descriptions, one per line.", ad({ descriptions: "One" })],
    ["An ad can have at most 4 descriptions.", ad({ descriptions: "1a\n2a\n3a\n4a\n5a" })],
    ["An ad can have at most 8 sitelinks.", ad({ sitelinks: "a\nb\nc\nd\ne\nf\ng\nh\ni" })],
    ["Headline 2 is over 90 characters. Google allows 30.", ad({ headlines: `One\n${"修".repeat(46)}\nThree` })],
    ["Description 1 is over 180 characters. Google allows 90.", ad({ descriptions: `${"x".repeat(181)}\nTwo` })],
    ["Type the address the ad opens.", ad({ finalUrl: "" })],
    ["The ad’s address must be on larkfield.example or one of its subdomains.", ad({ finalUrl: "https://other.example/x" })],
  ];
  test("names one thing at a time, in the server's own words", () => {
    for (const [why, d] of cases) {
      expect(adWhy(d)).toBe(why);
      const { subject } = subjectStart(d);
      expect(() => checkedAd({ url: d.address }, subject as Parameters<typeof checkedAd>[1])).toThrow(why);
    }
    // A project that is only a name has no website, so the ad may open any. A whole campaign has one.
    expect(adWhy(ad({}, { address: "" }))).toBeNull();
    expect(adWhy(ad({ finalUrl: "https://other.example/x" }, { project: "~k3f9a2m7q1xz" }))).toBeNull();
    expect(adWhy(ad({}, { address: "", campaign: { ad: "searchAd", limit: "" } }))).toBe("Type the website this is for.");
  });

  test("a pasted search term over 80 characters is kept and refused with a reason", () => {
    const d = ad({}, {}, "x".repeat(81));
    expect(adWhy(d)).toBe("Keep the search term to 80 characters. It has 81.");
    expect(form(d)).toContain("x".repeat(81));
    expect(form(d)).not.toContain('maxLength="80"');
    expect(adWhy(ad({}, {}, "👍🏽".repeat(80)))).toBeNull();
  });

  test("a good ad can start, long lines and subdomains included", () => {
    expect(adWhy(ad())).toBeNull();
    expect(adWhy(ad({ headlines: `${"x".repeat(31)}\nTwo\nThree`, finalUrl: "go.larkfield.example" }))).toBeNull();
    expect(subjectWhy(ad({ descriptions: "" }))).toBe("Add at least 2 descriptions, one per line.");
    expect(adWhy(blank())).toBeNull();
  });
});

describe("starting a search ad test", () => {
  test("sends the search term, the cleaned fields and the landing page test", () => {
    const d = ad({ headlines: "1. One\r\n\r\n2. Two\r\nThree", path1: " repairs ", path2: "", business: " Larkfield " }, { landing: true, kind: "quick" }, " emergency plumber ");
    expect(subjectStart(d)).toEqual({ url: "larkfield.example", quick: true, landing: true, subject: { type: "searchAd", title: "emergency plumber", files: [], fields: { headlines: "One\nTwo\nThree", descriptions: FIELDS.descriptions, finalUrl: FIELDS.finalUrl, path1: "repairs", business: "Larkfield" } } });
    expect(subjectStart(ad())).not.toHaveProperty("landing", true);
  });

  test("the landing page choice stays with the ad: a page never sends it, and the next test starts without it", () => {
    const d = ad({}, { landing: true }), page = { ...pickType(d, "page") } as Draft & { subject: DraftSubject };
    expect(subjectStart(page)).not.toHaveProperty("landing");
    expect(testsLanding(pickType(d, "website"), false)).toBe(false);
    expect(afterStart(d).landing).toBeUndefined();
  });

  test("while it starts, a bar says what is happening; a refusal shows its reason", () => {
    const busy = html(<StartState busy error={null} chat={false} />);
    expect(busy).toContain('role="status"');
    expect(busy).toContain("Writing the results page");
    expect(html(<StartState busy error={null} chat />)).not.toContain("Writing the results page");
    const refused = html(<StartState busy={false} error="The team has no credit." chat={false} />);
    expect(refused).toContain('role="alert"');
    expect(refused).toContain("The team has no credit.");
    expect(html(<StartState busy={false} error={null} chat={false} />)).toBe("");
  });
});

describe("testing a search ad again", () => {
  const setup = { url: "https://scene.climbos.invalid/", mode: "motivation", task: "", devices: "mixed", personas: [{ id: "p1" }], signedIn: false, spendLimit: 5, subject: { type: "searchAd", title: "emergency plumber", files: [], fields: { ...FIELDS, business: "Larkfield", results: "{}", landing: "ok", landingTitle: "T", landingText: "X", brand: "larkfield.example" } } } as unknown as Setup;
  test("keeps what the person typed and asks for the same other results", () => {
    expect(againOf(setup, "larkfield.example", "run-1")).toEqual({ address: "https://larkfield.example", project: "larkfield.example", type: "searchAd", subject: { type: "searchAd", title: "emergency plumber", text: "", files: [], fields: { ...FIELDS, business: "Larkfield", resultsOf: "run-1" } } });
    expect(againOf(setup, "larkfield.example").subject!.fields).not.toHaveProperty("resultsOf");
  });
  test("an audience study asks for its first test's results", () => {
    expect(studyAgain({ host: "larkfield.example", audiences: [{ set: "a" }] }, [{ set: "a", setup, uuid: "run-2" }]).subject!.fields).toMatchObject({ resultsOf: "run-2" });
  });
});

describe("where a search ad test may run", () => {
  test("this Mac and a chat app only when the Mac app says it plays ads", () => {
    expect(macPlays("searchAd", { emails: true })).toBe(false);
    expect(macPlays("searchAd", { ads: true })).toBe(true);
    expect(macPlays("newsletter", { ads: true })).toBe(false);
    expect(offersMac("searchAd", { pages: true, emails: true })).toBe(false);
    expect(waitsForMac("searchAd", undefined)).toBe(true);
    expect(retestArgs({ team: "t1" as never, uuid: "r1", finding: "F1", chat: null, info: { ads: true } })).toMatchObject({ macAds: true, macEmails: false });
  });
});
