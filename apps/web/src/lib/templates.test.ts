// The starting templates for each type of test: their groups exist, applying one sets the audience and leaves the email alone.
import { builtIn } from "@climbos/engine";
import { describe, expect, test } from "vitest";
import { blank } from "@/screens/app";
import { pickType } from "@/screens/new-test-types";
import { tileStep } from "@/ui/kit";
import { applyTemplate, edited, TEMPLATES, templatesFor } from "./templates";

const byId = (id: string) => TEMPLATES.find((t) => t.id === id)!;

describe("templates", () => {
  test("there are 43, each for a type that has a form, and each uses a group that exists", () => {
    expect(TEMPLATES).toHaveLength(43);
    expect(templatesFor("searchAd").map((t) => t.id)).toEqual(["ad-local-service", "ad-online-shop", "ad-business-software", "ad-quick"]);
    expect(templatesFor("newsletter").map((t) => t.id)).toEqual(["monthly-newsletter", "sale-newsletter", "product-update", "newsletter-quick"]);
    expect(templatesFor("coldEmail").map((t) => t.id)).toEqual(["cold-first", "cold-follow-up", "cold-small-business", "cold-quick"]);
    expect(templatesFor("socialAd").map((t) => t.id)).toEqual(["social-ad-shop", "social-ad-work", "social-ad-video", "social-ad-quick"]);
    expect(templatesFor("socialPost").map((t) => t.id)).toEqual(["post-launch", "post-photo", "post-short", "post-quick"]);
    expect(templatesFor("banner").map((t) => t.id)).toEqual(["banner-set", "banner-quick"]);
    expect([...templatesFor("profile"), ...templatesFor("prototype")]).toEqual([]);
    expect(templatesFor("website")).toEqual([]);
    expect(templatesFor("deck").map((t) => t.id)).toEqual(["deck-sales", "deck-pitch", "deck-quick"]);
    expect(templatesFor("proposal").map((t) => t.id)).toEqual(["proposal-committee", "proposal-small"]);
    expect(templatesFor("onePager").map((t) => [t.id, t.fields?.form])).toEqual([["one-pager", "onePager"], ["case-study", "caseStudy"], ["lead-magnet", "leadMagnet"]]);
    expect([...templatesFor("pressRelease"), ...templatesFor("jobPost")].map((t) => [t.id, t.set, t.count, t.devices])).toEqual([["press-journalists", "journalists", 10, "desktop"], ["job-post", "us-professionals", 10, "mixed"]]);
    expect(TEMPLATES.slice(22, 32).filter((t) => t.confirm).map((t) => t.id)).toEqual(["deck-sales", "proposal-committee"]);
    expect(TEMPLATES.slice(32).map((t) => [t.id, t.type, t.title, t.set, t.count, t.devices, t.fields])).toEqual([
      ["sequence-welcome", "sequence", "Welcome sequence", "built-in", 10, "mixed", undefined],
      ["sequence-cold", "sequence", "Cold follow-ups", "us-professionals", 10, "desktop", { inbox: "work" }],
      ["product-welcome", "productEmail", "Welcome email", "built-in", 10, "mixed", { moment: "welcome" }],
      ["product-receipt", "productEmail", "Receipt", "built-in", 10, "mixed", { moment: "receipt" }],
      ["product-trial", "productEmail", "Trial ending", "us-professionals", 10, "mixed", { moment: "trial" }],
      ["listing", "appListing", "App listing", "built-in", 10, "phone", undefined],
      ["video", "youtube", "Video title and thumbnail", "built-in", 10, "mixed", undefined],
      ["video-versions", "youtube", "Two thumbnails, same viewers", "built-in", 10, "mixed", undefined],
      ["ai-answer", "aiAnswer", "What an AI assistant says", "us-professionals", 10, "desktop", undefined],
      ["voice", "brandVoice", "Brand voice", "built-in", 10, "mixed", undefined],
      ["support", "support", "Support replies", "built-in", 9, "mixed", undefined],
    ]);
    expect(templatesFor("youtube")).toHaveLength(2);
    expect(byId("job-post").note).toBe("Or write people for the role on the People page");
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(43);
    for (const t of TEMPLATES) expect(builtIn.some((b) => b.id === t.set), t.id).toBe(true);
  });

  test("the quick ones are the only ones with three readers", () => {
    for (const t of TEMPLATES) expect(t.quick).toBe(t.count === 3);
    expect(TEMPLATES.filter((t) => t.quick).map((t) => t.id)).toEqual(["newsletter-quick", "cold-quick", "ad-quick", "social-ad-quick", "post-quick", "banner-quick", "deck-quick"]);
  });

  test("a sale newsletter sets its audience and keeps the email as typed", () => {
    const typed = { ...pickType(blank(), "newsletter"), address: "https://shop.com", sets: ["a", "b"] };
    typed.subject = { ...typed.subject!, title: "My subject", text: "My words", fields: { fromAddress: "news@shop.com" } };
    const out = applyTemplate(typed, byId("sale-newsletter"));
    expect(out).toMatchObject({ set: "us-shoppers", sets: [], devices: "phone", count: 10, kind: "full", confirm: true, template: "sale-newsletter" });
    expect(out.subject).toBe(typed.subject);
    expect(out.address).toBe("https://shop.com");
  });

  test("a quick template switches the quick check on, and a template that doesn't confirm says so", () => {
    const d = pickType(blank(), "coldEmail");
    expect(applyTemplate(d, byId("cold-quick"))).toMatchObject({ kind: "quick", count: 3, confirm: true, devices: "desktop" });
    expect(applyTemplate(d, byId("cold-follow-up"))).toMatchObject({ kind: "full", confirm: false });
    expect(applyTemplate({ ...d, kind: "quick" }, byId("product-update")).kind).toBe("full");
  });

  test("titles and notes never mention gender or income, and never promise results", () => {
    for (const t of TEMPLATES) {
      expect(`${t.title} ${t.note}`, t.id).not.toMatch(/\b(gender|men|women|male|female|income|salary|wealthy|rich|poor)\b/i);
      expect(t.note, t.id).not.toMatch(/guarantee|boost|increase|more sales|higher/i);
      expect(t.note.length, t.id).toBeLessThanOrEqual(70);
    }
  });

  test("a spending limit the person set stays, and an automatic one stays automatic", () => {
    const d = pickType(blank(), "newsletter");
    expect(applyTemplate({ ...d, limit: 20 }, byId("sale-newsletter")).limit).toBe(20);
    expect(applyTemplate({ ...d, limit: null }, byId("sale-newsletter")).limit).toBeNull();
  });

  test("a post template sets the feed and keeps the words, the files, the other fields and a limit the person set", () => {
    const d = pickType(blank(), "socialPost"), file = { key: "k", name: "a.png", mime: "image/png", size: 1, progress: 1, id: "a" };
    d.subject = { ...d.subject!, text: "We’re open", files: [file], fields: { feed: "photo", name: "Larkfield" } };
    const out = applyTemplate({ ...d, limit: 12, address: "larkfield.example" }, byId("post-launch"));
    expect(out).toMatchObject({ set: "us-professionals", devices: "mixed", count: 10, kind: "full", confirm: false, limit: 12, address: "larkfield.example", template: "post-launch" });
    expect(out.subject).toEqual({ type: "socialPost", title: "", text: "We’re open", files: [file], fields: { feed: "work", name: "Larkfield" } });
  });

  test("no social template confirms, names a network or a real brand", () => {
    for (const t of TEMPLATES.filter((x) => ["socialAd", "socialPost", "banner"].includes(x.type))) {
      expect(t.confirm, t.id).toBe(false);
      expect(`${t.title} ${t.note}`, t.id).not.toMatch(/instagram|facebook|tiktok|linkedin|threads|twitter|youtube|figma|google/i);
    }
  });

  test("changing the readers, devices or kind by hand puts away the template mark", () => {
    for (const part of [{ count: 5 }, { devices: "phone" as const }, { kind: "quick" as const }, { set: "built-in" }]) expect(edited(part)).toEqual({ ...part, template: undefined });
    expect(edited({ address: "x.com" })).toEqual({ address: "x.com" });
    expect(edited({ count: 3, template: "cold-quick" })).toEqual({ count: 3, template: "cold-quick" });
  });

  test("the ad templates are the ones agreed", () => {
    expect(templatesFor("searchAd").map((t) => [t.title, t.note, t.set, t.count, t.devices, t.quick, t.confirm, Boolean(t.landing)])).toEqual([
      ["Local service", "A mix of Americans, searching on phones", "us-mix-1", 10, "phone", false, false, true],
      ["Online shop", "Shoppers in the US, on phones and computers", "us-shoppers", 10, "mixed", false, false, true],
      ["Software for business", "Professionals in the US, on a computer", "us-professionals", 10, "desktop", false, false, true],
      ["Quick headline check", "Three searchers, a mix of Americans", "us-mix-1", 3, "mixed", true, true, false],
    ]);
    // The server refuses the pair, so no template may ask for both.
    for (const t of TEMPLATES) expect(Boolean(t.landing && t.confirm), t.id).toBe(false);
  });

  test("an ad template sets the landing page test, keeps the ad as typed and a limit the person set", () => {
    const d = pickType(blank(), "searchAd");
    d.subject = { ...d.subject!, title: "emergency plumber", fields: { headlines: "A\nB\nC" } };
    const out = applyTemplate({ ...d, limit: 20, address: "larkfield.example" }, byId("ad-online-shop"));
    expect(out).toMatchObject({ set: "us-shoppers", sets: [], count: 10, devices: "mixed", kind: "full", landing: true, limit: 20, address: "larkfield.example", template: "ad-online-shop" });
    expect(out.subject).toBe(d.subject);
    expect(applyTemplate({ ...d, landing: true }, byId("ad-quick")).landing).toBe(false);
    expect(applyTemplate({ ...d, landing: true }, byId("sale-newsletter")).landing).toBe(false);
  });

  test("changing the landing page test or the confirming group by hand puts away the mark too", () => {
    for (const part of [{ landing: true, place: "cloud" as const }, { confirm: false }]) expect(edited(part)).toStrictEqual({ ...part, template: undefined });
  });

  test("arrow keys on tiles with none picked go to the first or the last", () => {
    expect([tileStep(-1, 1, 4), tileStep(-1, -1, 4), tileStep(0, -1, 4), tileStep(3, 1, 4), tileStep(1, 1, 4)]).toEqual([0, 3, 3, 0, 2]);
  });
});
