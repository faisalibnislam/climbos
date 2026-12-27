// "What stops people buying" and "Promised and found" as a report shows them: on the overview, a shared page, the PDF, a quick check, the comparison with the last test and for programs.
import { describe, expect, it } from "vitest";
import * as E from "./index.ts";
import { sampleStops } from "../test/stops-reports.ts";

const text = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/\s+/g, " ");
const part = (html: string, id: string) => { const at = html.indexOf(`<section id="${id}"`); return at < 0 ? "" : html.slice(at, html.indexOf("</section>", at)); };
const picture = (name: string) => (name ? `p/${name}` : ""), WHY = "what-stops-people-buying", BOTH = "promised-and-found";
const { now, before } = sampleStops(), old = structuredClone(now);
for (const v of old.visits) { delete v.steps[0]!.act.expects; delete v.interview!.for_them; delete v.interview!.objections; delete v.interview!.kept_promise; }
delete old.analysis!.stops;

describe("the overview", () => {
  const html = E.overview(now, undefined, picture), why = text(part(html, WHY)), both = text(part(html, BOTH));
  it("lists the reasons with their people and words, and says that they aren't graded", () => {
    expect(why).toMatch(/^ ?What stops people buying From 8 visitors, the reason of most people first\. Not part of the grade\./);
    expect(why).toContain("4 of 7 Shipping costs only show at the last step");
    expect(why.indexOf("4 of 7")).toBeLessThan(why.indexOf("2 of 7"));
    expect(why).toMatch(/“[^”]+” [A-Z][\w ]+, on “Basket”/);
    expect(why).toContain("1 visitor said the website isn’t for someone like them, so their reasons aren’t counted.");
  });
  it("shows what was expected and found side by side, with both screens", () => {
    expect(both).toContain("Not part of the grade.");
    expect(both).toContain("4 of 8 found what they expected. 1 found only part of it, 2 found something else and 1 never got far enough to tell.");
    const html2 = part(html, BOTH), v = now.visits.find((x) => x.interview!.kept_promise!.answer === "broken")!;
    expect(html2).toContain(`p/${v.steps[0]!.screenshot}`);
    expect(html2.match(/<img[^>]+src="p\//g)!.length).toBe(6);
    expect(html2).not.toMatch(/<img(?![^>]*alt="[^"]+")[^>]*src="p\//);
  });
  it("uses the word that fits the site, and has a place in the contents", () => {
    for (const [wants, id] of [["signing up", "what-stops-people-signing-up"], ["getting in touch", "what-stops-people-getting-in-touch"], ["going further", "what-stops-people-going-further"]] as const) expect(E.overview({ ...now, analysis: { ...now.analysis!, stops: { ...now.analysis!.stops!, wants } } })).toContain(`<section id="${id}"`);
    expect(E.contents(html).map((x) => x.id)).toEqual(expect.arrayContaining([WHY, BOTH]));
  });
  it("leaves both out of a test from before", () => { for (const h of [E.overview(old), E.reportHtml(old), E.reportHtml(old, { pdf: true, previous: before })]) expect(h).not.toMatch(/What stops people|Promised and found|Found what they expected/); });
  it("keeps what people wrote as words", () => {
    const odd = structuredClone(now);
    odd.analysis!.stops!.groups[0]!.what = "<script>x</script>";
    for (const v of odd.visits) { v.steps[0]!.act.expects &&= "<img src=x>"; for (const o of v.interview!.objections!) o.page = "\"><b>"; if (v.interview!.kept_promise) v.interview!.kept_promise.different = "<i>"; }
    const h = part(E.reportHtml(odd, { pdf: true }), WHY) + part(E.reportHtml(odd), BOTH);
    expect(h).toContain("&lt;script&gt;");
    expect(h).not.toMatch(/<script>|<img src=x>|"><b>”|<i>/);
  });
});
describe("honest about who it comes from", () => {
  const people = (change: (v: E.Visit, n: number) => void) => { const r = structuredClone(now); r.visits.forEach(change); return text(part(E.overview(r), WHY)); };
  it("says how many were never asked, and doesn't count them", () => {
    const t = people((v, n) => { if (n < 2) { delete v.interview!.objections; delete v.interview!.for_them; } });
    expect(t).toMatch(/From 6 of 8 visitors/);
    expect(t).toContain("2 visitors came before this was asked.");
  });
  it("says so when nobody had anything against it", () => expect(people((v) => { v.interview!.objections = []; v.interview!.for_them = true; })).toContain("None of the 8 visitors named anything that would keep them from buying."));
  it("says so when it is for nobody who came", () => expect(people((v) => { v.interview!.for_them = false; })).toContain("All 8 visitors said the website isn’t for someone like them, so there are no reasons to count."));
});
describe("everywhere else", () => {
  it("is in the shared page and the PDF with the overview, and not without it", () => {
    for (const pdf of [false, true]) { const h = E.reportHtml(now, { pdf, picture }); expect([part(h, WHY), part(h, BOTH)].every(Boolean)).toBe(true); }
    expect(part(E.reportHtml(now, { pdf: true, picture }), BOTH)).not.toContain("<a ");
    expect(E.reportHtml(now, { parts: ["findings"] })).not.toContain(`id="${WHY}"`);
    expect(E.reportHtml(now, { brand: { company: "Acme", color: "#224466", website: "", footer: "" } }).split(`id="${WHY}"`)[1]!.split("</section>")[0]).not.toMatch(/climbOS|Claude/);
  });
  it("stands with each person of a shared page", () => {
    const h = text(E.reportHtml(now, { parts: ["visitors"] }));
    expect(h).toContain("Expected at first: Candles with free delivery Was it so? No: Shipping costs $8 unless I spend $60 Would stop them: Shipping was $8 at the end, after it said free; I don’t see how to return one");
    expect(h).toContain("Was it so? They never got that far Is it for them? No");
  });
  it("is on the one page of a quick check, in words", () => {
    const h = E.overview({ ...now, setup: { ...now.setup, quick: true } }, undefined, picture);
    expect(part(h, WHY)).not.toBe("");
    expect(part(h, BOTH)).not.toContain("<img");
  });
  it("shows what changed since the last test", () => {
    const t = text(part(E.reportHtml(now, { previous: before }), "since-the-last-test"));
    expect(t).toContain("Shipping costs only show at the last step 6 of 8 4 of 7");
    expect(t).toContain("No way to pay by invoice 3 of 8 0 of 7");
    expect(t).toMatch(/Nothing says how to send it back 0 of 8 2 of 7/);
    expect(t).toContain("Found what they expected 2 of 8 4 of 8");
    expect(E.stopsSince(now, old)).toBe("");
  });
  it("claims nothing about reasons of a test this one wasn't compared with when it was written", () => {
    const t = text(E.stopsSince({ ...now, previousRun: "another" }, before));
    expect(t).not.toMatch(/invoice|send it back/);
    expect(t).toContain("Found what they expected 2 of 8 4 of 8");
  });
  it("is told to programs in counts and words", () => {
    const s = E.stopsSummary(now)!;
    expect(s.what_stops_people).toMatchObject({ from: "buying", visitors_counted: 7, site_not_for_them: 1 });
    expect(s.what_stops_people.reasons[0]).toMatchObject({ reason: "Shipping costs only show at the last step", visitors: 4 });
    expect(s.what_stops_people.reasons[0]!.said).toHaveLength(2);
    expect(s.promises).toMatchObject({ visitors_counted: 8, kept: 4, partly: 1, broken: 2, never_checked: 1 });
    expect(s.promises!.not_as_expected[0]).toMatchObject({ kept: "no" });
    expect(E.stopsSummary(old)).toBeNull();
    expect(E.chatSummary(now).text).toContain("What stops people buying: Shipping costs only show at the last step (4 of 7)");
    expect(E.chatSummary(old).text).not.toContain("What stops");
  });
});
