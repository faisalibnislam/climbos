// The codes in an ad that Google or Meta fills in: what people see in their place, and which ones only the sender or the network knows.
import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as E.Run, now = new Date("2026-12-24T12:00:00Z");
const google = (headlines: string[], fields: Record<string, string> = {}): E.Subject => ({ type: "searchAd", title: "emergency plumber", files: [], fields: { headlines: headlines.join("\n"), descriptions: "We come out day and night.\nNo call-out fee.", finalUrl: "https://larkfield.example/", business: "Larkfield Plumbing", seed: "one", ...fields } });
const meta = (text: string, fields: Record<string, string> = {}): E.Subject => ({ type: "socialAd", title: "", text, files: [], fields: { feed: "photo", name: "Larkfield Boots", seed: "one", ...fields } });
const lines = (...all: string[]) => E.readAd(E.fillAd(google(all), {}, now).subject).headlines;

describe("a search ad", () => {
  test("shows the default text as it was typed, whatever the casing of the code", () => {
    expect(lines("{KeyWord:Emergency Plumber}", "Book {keyword:a plumber} today", "{KEYWORD:Plumbers} near you", "Only {param1:£49}", "Plumbers in {LOCATION(City):Leeds}", "From {CUSTOMIZER.price:£49}", "{=IF(device=mobile,Call now):Get a quote}", "{=IF(audience IN(new,old),Hello again):Welcome}"))
      .toEqual(["Emergency Plumber", "Book a plumber today", "Plumbers near you", "Only £49", "Plumbers in Leeds", "From £49", "Get a quote", "Welcome"]);
  });
  test("a countdown shows the time left on the day of the test, in every form Google takes", () => {
    expect(lines("Ends in {COUNTDOWN(2026-12-31 23:59:59,5)}", "Ends in {=COUNTDOWN(\"2026/12/25 12:00:00\",\"en-US\",5)}", "Ends in {GLOBAL_COUNTDOWN(2026-12-24 15:30:00)}", "Noch {=COUNTDOWN(\"2026/12/31 23:59:59\",\"de\")}", "Ends in {COUNTDOWN(2026-12-24 12:20:00)}"))
      .toEqual(["Ends in 7 days", "Ends in 1 day", "Ends in 3 hours", "Noch 7 Tage", "Ends in 20 minutes"]);
  });
  test("what only Google knows is left for the person to say, and a countdown that has ended too", () => {
    const ad = google(["From {CUSTOMIZER.price}", "In {LOCATION(City)}", "Ends in {COUNTDOWN(2026-01-01 00:00:00)}", "{KeyWord:}"]), { left } = E.fillAd(ad, {}, now);
    expect(left).toEqual(["{CUSTOMIZER.price}", "{LOCATION(City)}", "{COUNTDOWN(2026-01-01 00:00:00)}"]);
    const said = E.fillAd(ad, { "{CUSTOMIZER.price}": "£49", "{LOCATION(City)}": "Leeds", "{COUNTDOWN(2026-01-01 00:00:00)}": "2 days" }, now);
    expect(said.left).toEqual([]);
    expect(E.readAd(said.subject).headlines).toEqual(["From £49", "In Leeds", "Ends in 2 days"]);
  });
  test("every part of the ad is filled in, but not its address, and braces that are no code stay", () => {
    const { subject } = E.fillAd(google(["A {b} c"], { descriptions: "{KeyWord:Boots} in stock", sitelinks: "{KeyWord:Boots} sale", path1: "{KeyWord:boots}", finalUrl: "https://larkfield.example/?k={keyword}" }), {}, now);
    expect(subject.fields).toMatchObject({ headlines: "A {b} c", descriptions: "Boots in stock", sitelinks: "Boots sale", path1: "boots", finalUrl: "https://larkfield.example/?k={keyword}" });
  });
});
describe("a catalog ad", () => {
  test("shows a plain stand-in for the product, and leaves out what has none", () => {
    const { subject, left } = E.fillAd(meta("{{product.name}} is back. Get {{product.name | titleize}} for {{product.price}}, from {{product.brand}}. {{product.description}}", { headline: "{{product.name}}" }), {}, now);
    expect([subject.text, subject.fields.headline, left]).toEqual(["This product is back. Get this product for the listed price, from Larkfield Boots.", "This product", []]);
  });
  test("a field that isn't the catalog's is left for the person to say", () => {
    expect(E.fillAd(meta("Hi {{first_name}}"), {}, now).left).toEqual(["{{first_name}}"]);
    expect(E.fillAd(meta("Get {{product.name}}"), { "{{product.name}}": "Trail boots" }, now).subject.text).toBe("Get Trail boots");
  });
});
test("an ad without codes, and everything that isn't an ad, stays the very same", () => {
  for (const s of [google(["Fast repairs"]), meta("Dry feet"), { ...meta("Hi {{product.name}}"), type: "socialPost" as const }]) expect(E.fillAd(s, {}, now)).toEqual({ subject: s, left: [] });
});
describe("the report", () => {
  const of = (subject: E.Subject): E.Run => ({ ...base, setup: { ...base.setup, subject } });
  test("says in one line what was stood in", () => {
    const run = of(E.fillAd(google(["{KeyWord:Boots} in stock", "{KeyWord:Boots} on sale", "Ends in {COUNTDOWN(2026-12-31 23:59:59)}"]), {}, now).subject);
    expect(E.stoodInNote(run)).toBe("Google fills in parts of this ad when it shows it. Here people saw “Boots” for {KeyWord:Boots} and “7 days” for {COUNTDOWN(2026-12-31 23:59:59)}.");
    expect(E.adFigures(run)).toContain("for {KeyWord:Boots}");
    const shop = of(E.fillAd(meta("Get {{product.name}}. {{product.description}}"), {}, now).subject);
    expect(E.stoodInNote(shop)).toBe("The ad network fills in parts of this ad when it shows it. Here people saw “this product” for {{product.name}} and nothing for {{product.description}}.");
    expect(E.feedNotes(shop)).toContain(E.stoodInNote(shop));
  });
  test("a version with other words doesn't say what isn't in it", () => {
    const { subject } = E.fillAd(google(["{KeyWord:Boots} in stock", "Dry {param1:feet}"]), {}, now);
    expect(E.stoodInNote(of({ ...subject, fields: { ...subject.fields, headlines: "Dry feet" } }))).toBe("Google fills in parts of this ad when it shows it. Here people saw “feet” for {param1:feet}.");
  });
  test("says nothing for an ad without codes, or a test from before they were filled in", () => {
    for (const s of [google(["Fast repairs"]), google(["{KeyWord:Boots}"])]) expect(E.stoodInNote(of(s))).toBeNull();
    expect(E.adFigures(of(google(["{KeyWord:Boots}"])))).toContain("{KeyWord:Boots}");
  });
  test("its writer is told not to blame the ad for them", async () => {
    const told = async (s: E.Subject) => {
      let words = "";
      const brain: E.Brain = { send: async (r) => { words = String(r.system[0]!.text); throw new Error("enough"); } };
      await new E.Analyst(brain, "claude-opus-5-5", new AbortController().signal).analyse(of(s), base.site!, base.audit!).catch(() => {});
      return words;
    };
    expect(await told(E.fillAd(google(["{KeyWord:Boots}"]), {}, now).subject)).toContain("Never report a stand-in");
    expect(await told(google(["Boots"]))).not.toContain("stand-in");
  });
});
