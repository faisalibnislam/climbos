import { expect, test } from "vitest";
import { adChecks, mainWords } from "./adChecks.ts";
import { KINDS } from "./kinds/index.ts";
import type { CheckResult, Subject } from "./types.ts";

/** An ordinary, acceptable ad. Every rule has to leave it alone. */
const good = {
  headlines: ["Emergency Plumber Today", "Larkfield Plumbing", "24/7 Callouts in Leeds", "Fixed Prices From £60", "Book a Visit Online", "Since 1998", "Gas Safe Engineers", "Burst Pipes Fixed Fast"],
  descriptions: ["Local plumbers on call day and night. Call for a free quote today!", "Boiler, drain and leak repairs across the USA of Yorkshire. Open 24/7.", "We clear blocked drains, save water and end drips. 12-month guarantee on parts."],
  finalUrl: "https://larkfield.example/emergency", path1: "emergency", path2: "plumber", business: "Larkfield Plumbing", sitelinks: ["Our prices", "Boiler repair"],
  landing: "ok", landingTitle: "Emergency plumber in Leeds | Larkfield Plumbing", landingText: "Call an emergency plumber any hour.",
};
type Fields = Partial<Record<keyof typeof good, string | string[]>>;
const ad = (change: Fields = {}, title = "emergency plumber near me"): Subject => ({
  type: "searchAd", title, files: [],
  fields: Object.fromEntries(Object.entries({ ...good, ...change }).map(([k, v]) => [k, Array.isArray(v) ? v.join("\n") : v!])),
});
const one = (id: string, change: Fields = {}, title?: string) => adChecks(ad(change, title)).find((c) => c.id === id)!;
const result = (id: string, change: Fields = {}, title?: string): CheckResult => one(id, change, title).result;
const heads = (n: number) => Array.from({ length: n }, (_, i) => `Offer number${i} here`);
/** The good headlines with these added at the front. */
const plus = (...h: string[]) => ({ headlines: [...h, ...good.headlines] });
const said = (d: string) => ({ descriptions: [d, ...good.descriptions.slice(1)] });

test("an ordinary ad passes every check, in the table's order, areas and weights", () => {
  const checks = adChecks(ad());
  expect(checks.filter((c) => c.result !== "pass").map((c) => `${c.id}: ${c.result} ${c.examples}`)).toEqual([]);
  expect(checks.map((c) => `${c.id} ${c.area} ${c.weight}`)).toEqual([
    "headlineCount copy 2", "descriptionCount copy 2", "headlineLength copy 3", "descriptionLength copy 3", "pathLength copy 1", "duplicates copy 2", "termInHeadline copy 2", "variety copy 1", "action copy 1", "sitelinks copy 0",
    "exclamation policy 3", "capitals policy 2", "symbols policy 2", "phone policy 2", "superlatives policy 1", "restricted policy 2",
    "finalUrl landing 3", "landingOpens landing 3", "messageMatch landing 2",
  ]);
});

test("headline and description counts", () => {
  for (const [n, r] of [[2, "fail"], [3, "warning"], [7, "warning"], [8, "pass"], [15, "pass"], [16, "fail"]] as const) expect(result("headlineCount", { headlines: heads(n) }), `${n}`).toBe(r);
  for (const [n, r] of [[1, "fail"], [2, "warning"], [3, "pass"], [4, "pass"], [5, "fail"]] as const) expect(result("descriptionCount", { descriptions: heads(n) }), `${n}`).toBe(r);
  expect(one("headlineCount", { headlines: heads(3) }).detail).toContain("More headlines give Google more combinations to try.");
});

test("lengths are counted as Google counts them", () => {
  const long = "Emergency Plumber Near You Today";
  expect(one("headlineLength", plus(long))).toMatchObject({ result: "fail", examples: ["“Emergency Plumber Near You Today” is 32 characters"] });
  expect(result("headlineLength", plus("水".repeat(15)))).toBe("pass");
  expect(result("headlineLength", plus("水".repeat(16)))).toBe("fail");
  expect(one("headlineLength", { headlines: Array.from({ length: 8 }, (_, i) => `${long} ${i}`) }).examples).toHaveLength(5);
  expect(result("descriptionLength", said("a".repeat(90)))).toBe("pass");
  expect(result("descriptionLength", said("a".repeat(91)))).toBe("fail");
  expect(result("pathLength", { path1: "", path2: "" })).toBe("pass");
  expect(result("pathLength", { path1: "a".repeat(15) })).toBe("pass");
  expect(result("pathLength", { path1: "a".repeat(16) })).toBe("fail");
  expect(result("pathLength", { path2: "two words" })).toBe("fail");
});

test("duplicate headlines", () => {
  expect(result("duplicates", plus("larkfield  plumbing!"))).toBe("fail");
  expect(result("duplicates", plus("Book a Visit Today"))).toBe("warning");
  // Short headlines that share one word, and offers that differ by a sign, are different headlines.
  expect(result("duplicates", plus("Drain Repair", "Boiler Repair", "$10 Off", "10% Off"))).toBe("pass");
});

test("the search term in the headlines", () => {
  expect(mainWords("The Best plumber near me for a Burst-Pipe")).toEqual(["plumber", "burst", "pipe"]);
  expect(result("termInHeadline", { headlines: ["Emergency Plumbers Today"] })).toBe("pass");
  expect(result("termInHeadline", { headlines: ["Your Local Plumber", "Emergency Help"] })).toBe("warning");
  expect(result("termInHeadline", { headlines: ["Plumbing Experts"] })).toBe("fail");
  expect(result("termInHeadline", { headlines: ["紧急水管工服务"] }, "水管工")).toBe("pass");
  expect(result("termInHeadline", { headlines: ["Hairdresser in Bath"] }, "hair dresser")).toBe("pass");
  expect(result("termInHeadline", { headlines: ["Hair Dresser in Bath"] }, "hairdresser")).toBe("pass");
  expect(result("termInHeadline", { headlines: ["Café in Leeds"] }, "cafe leeds")).toBe("pass");
  expect(result("termInHeadline", { headlines: ["上海专业水管维修"] }, "上海水管维修")).toBe("warning");
  expect(result("termInHeadline", { headlines: ["北京蛋糕"] }, "上海水管维修")).toBe("fail");
  expect(result("messageMatch", { landingText: "上海专业水管维修", landingTitle: "" }, "上海水管维修")).toBe("warning");
  expect(result("termInHeadline", {}, "near me")).toBe("notChecked");
  expect(result("termInHeadline", {}, "")).toBe("notChecked");
});

test("headlines that start the same way", () => {
  expect(result("variety", { headlines: ["Book Today", "Book Online", "Fast Help", "Local Team"] })).toBe("warning");
  expect(result("variety", { headlines: ["Book Today", "Book Online", "Fast Help", "Local Team", "Fair Prices"] })).toBe("pass");
  expect(result("variety", { headlines: ["Book Today", "Fast Help"] })).toBe("pass");
});

test("something to do", () => {
  const none = { headlines: ["Larkfield Plumbing"], descriptions: ["Plumbers in Leeds since 1998."] };
  expect(result("action", none)).toBe("warning");
  expect(result("action", { ...none, descriptions: ["Sign up for reminders."] })).toBe("pass");
  // The list is English, so it says nothing of an ad in another language.
  expect(result("action", { headlines: ["紧急水管工"], descriptions: ["立即致电"] })).toBe("notChecked");
  expect(result("action", { headlines: ["Zahnarzt in München", "Termine Online"], descriptions: ["Jetzt Termin buchen.", "Faire Preise."] })).toBe("notChecked");
});

test("sitelinks are shown, never graded", () => {
  expect(one("sitelinks", { sitelinks: [] })).toMatchObject({ result: "warning", weight: 0, detail: "Ads with sitelinks take up more room." });
  expect(result("sitelinks", { sitelinks: ["a".repeat(26)] })).toBe("warning");
  expect(result("sitelinks", { sitelinks: ["a", "b", "c", "d", "e", "f", "g", "h"] })).toBe("pass");
  expect(result("sitelinks", { sitelinks: ["a", "b", "c", "d", "e", "f", "g", "h", "i"] })).toBe("warning");
});

test("exclamation marks and repeated punctuation", () => {
  expect(result("exclamation", plus("Call Now!"))).toBe("fail");
  expect(result("exclamation", said("Call now! Save today!"))).toBe("fail");
  for (const d of ["Leaks?? Call us.", "Leaks... we fix them.", "Call us!!"]) expect(result("exclamation", said(d)), d).toBe("fail");
  expect(result("exclamation", said("Leaking? We come today. Rated 4.9 by 1.200 people."))).toBe("pass");
});

test("an ad in Danish, Norwegian or Dutch isn't judged by English words to act on", () => {
  const foreign = (headlines: string[], descriptions: string[]) => result("action", { ...good, headlines, descriptions });
  expect(foreign(["Rørlægger i Aarhus", "Hurtig hjælp til dig", "Fast pris"], ["Vi kommer samme dag for en fast pris.", "Døgnvagt for hele byen."])).toBe("notChecked");
  expect(foreign(["Rørlegger i Bergen", "Rask hjelp hjemme", "Fast pris"], ["Vi kommer samme dag for en fast pris.", "Døgnvakt for hele byen."])).toBe("notChecked");
  expect(foreign(["Loodgieter in Utrecht", "Lekkage of verstopping", "Vaste prijs"], ["Wij komen vandaag of morgen langs.", "Dag en nacht bereikbaar."])).toBe("notChecked");
});
test("words in capitals", () => {
  expect(result("capitals", plus("USA 24/7 HVAC B2B Help", "SEO PPC CRM"))).toBe("pass");
  for (const h of ["ABTA & ATOL Protected", "IELTS and TOEFL Prep", "LEGO & DUPLO Sets", "HCPC, FENSA, RICS, CSCS, BACP", "Sizes S to XXXL", "XXXXL at IKEA and ASOS", "ACCA and CIMA Courses", "AAT, NVQ, BTEC & GCSE"]) expect(result("capitals", plus(h)), h).toBe("pass");
  // One unknown short form, or a few apart from each other, may be perfectly good.
  for (const h of ["XQRT Approved", "PLUMBERS", "FREE Quotes CALL Us", "ABTA MEMBER"]) expect(result("capitals", plus(h)), h).toBe("warning");
  for (const h of ["BEST PLUMBERS", "BOOK NOW", "Get FREE BOOK CALL"]) expect(result("capitals", plus(h)), h).toBe("fail");
  expect(result("capitals", said("CALL OUR TEAM today."))).toBe("fail");
  expect(result("capitals", { ...plus("ACME Boiler Care"), business: "ACME Heating" })).toBe("pass");
});

test("symbols used as decoration", () => {
  for (const h of ["★ Top Service", "✓ Fixed Prices", "► Book Now", "We ♥ Pipes", "Plumber 🔧", "Fast → Friendly", "Local • Team"]) expect(result("symbols", plus(h)), h).toBe("fail");
  expect(result("symbols", plus("Larkfield® Pipes™ © 2026", "Save £20 & 10% Off $5+", "Larkfield | Leeds", "Heat to 21°C", "Unit #4 @ Kirkgate"))).toBe("pass");
});

test("phone numbers", () => {
  for (const s of ["(555) 010-0199", "+44 20 7946 0000", "020 7946 0000", "0800 123 456", "1-800-555-0199", "555.010.0199", "Call 555-0199"]) expect(result("phone", said(`Ring ${s} now.`)), s).toBe("fail");
  for (const s of ["Open 24/7", "Since 1998", "Trusted 1998-2026", "Over 10,000,000 sold", "Save $500-1000 a year", "Jobs from £100 - £2,500", "ISO 9001:2015 certified", "Open 08.00 - 18.00", "Open 09.30 - 17.30 365 days a year", "09:00–17:30 1000 jobs", "Open 9.00 to 17.00 365 days"]) expect(result("phone", said(s)), s).toBe("pass");
});

test("claims that need proof", () => {
  for (const s of ["The best plumbers", "#1 in Leeds", "Number one choice", "No.1 for drains", "Top-rated team", "Cheapest in town", "Lowest prices", "Results guaranteed"]) expect(result("superlatives", said(s)), s).toBe("warning");
  for (const s of ["12-month guarantee", "Unit #10", "Bestow House", "A number of options", "No 1 call-out fee"]) expect(result("superlatives", said(s)), s).toBe("pass");
});

test("restricted phrases", () => {
  for (const s of ["Click here", "A miracle cure", "The miracle pill", "Cures diabetes fast", "This cures acne", "Cure anxiety today", "A cure for snoring", "Risk-free trial", "Guaranteed returns", "Lose weight fast", "No credit check", "Cure your diabetes", "This will cure your anxiety", "Cures back pain fast", "Cure tinnitus", "Cure for the migraine", "Miracle weight loss", "The miracle treatment for hair loss", "Cures my psoriasis"]) expect(result("restricted", said(s)), s).toBe("fail");
  for (const s of ["Every click counts, 40 clicks", "Cured meats delivered", "Secure and accurate", "Award winner", "Act on a leak today", "Credit cards accepted", "Cure Gel in 30 Seconds", "Gels cure for 30 seconds", "Miracle-Gro Stockists", "It will cure damp", "Cure damp", "Cured bacon", "Cure your concrete"]) expect(result("restricted", said(s)), s).toBe("pass");
});

test("the landing page", () => {
  expect(result("finalUrl", { finalUrl: "http://larkfield.example/emergency" })).toBe("warning");
  for (const finalUrl of ["", "larkfield.example", "ftp://larkfield.example", "https://", "mailto:a@larkfield.example"]) expect(result("finalUrl", { finalUrl }), finalUrl).toBe("fail");
  expect(one("landingOpens", { landing: "failed" })).toMatchObject({ result: "fail", detail: "The landing page didn’t open when the test started." });
  expect(result("landingOpens", { landing: "" })).toBe("notChecked");
  expect(result("messageMatch", { landingTitle: "Plumbers", landingText: "We fix pipes." })).toBe("warning");
  expect(one("messageMatch", { landingTitle: "Cakes", landingText: "We bake." })).toMatchObject({ result: "fail", detail: "The page doesn’t repeat what the ad promises." });
  expect(result("messageMatch", { landingText: "" })).toBe("notChecked");
  // Text left over from an earlier start says nothing of a page that didn't open.
  for (const landing of ["failed", ""]) expect(result("messageMatch", { landing }), landing).toBe("notChecked");
  expect(result("messageMatch", {}, "near me")).toBe("notChecked");
});

test("an ad with nothing typed still gets its checks, and the kind gives them", () => {
  const empty: Subject = { type: "searchAd", title: "", files: [], fields: {} };
  expect(adChecks(empty)).toHaveLength(19);
  expect(KINDS.searchAd!.checks(ad())).toEqual(adChecks(ad()));
});

test("no check speaks for Google's decision", () => {
  const bad = ad({ ...plus("BEST PLUMBERS!! ★", "Call 0113 496 0000"), descriptions: ["Click here for FREE quotes!!"] });
  const details = adChecks(bad).map((c) => c.detail).join(" ");
  expect(details).not.toMatch(/Google (often )?(refuses|rejects|bans|asks)/);
  expect(one("capitals", plus("XQRT Approved")).detail).toContain("may refuse");
  expect(one("phone", said("Ring 020 7946 0000.")).detail).toContain("Google’s ad rules don’t allow");
});
