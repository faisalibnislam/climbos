// The starting templates for newsletter and cold email tests: their groups exist, applying one sets the audience and leaves the email alone.
import { builtIn } from "@climbos/engine";
import { describe, expect, test } from "vitest";
import { blank } from "@/screens/app";
import { pickType } from "@/screens/new-test-types";
import { tileStep } from "@/ui/kit";
import { applyTemplate, edited, TEMPLATES, templatesFor } from "./templates";

const byId = (id: string) => TEMPLATES.find((t) => t.id === id)!;

describe("templates", () => {
  test("there are eight, four for each email type, and each uses a group that exists", () => {
    expect(TEMPLATES).toHaveLength(8);
    expect(templatesFor("newsletter").map((t) => t.id)).toEqual(["monthly-newsletter", "sale-newsletter", "product-update", "newsletter-quick"]);
    expect(templatesFor("coldEmail").map((t) => t.id)).toEqual(["cold-first", "cold-follow-up", "cold-small-business", "cold-quick"]);
    expect(templatesFor("website")).toEqual([]);
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(8);
    for (const t of TEMPLATES) expect(builtIn.some((b) => b.id === t.set), t.id).toBe(true);
  });

  test("the quick ones are the only ones with three readers", () => {
    for (const t of TEMPLATES) expect(t.quick).toBe(t.count === 3);
    expect(TEMPLATES.filter((t) => t.quick).map((t) => t.id)).toEqual(["newsletter-quick", "cold-quick"]);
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

  test("changing the readers, devices or kind by hand puts away the template mark", () => {
    for (const part of [{ count: 5 }, { devices: "phone" as const }, { kind: "quick" as const }, { set: "built-in" }]) expect(edited(part)).toEqual({ ...part, template: undefined });
    expect(edited({ address: "x.com" })).toEqual({ address: "x.com" });
    expect(edited({ count: 3, template: "cold-quick" })).toEqual({ count: 3, template: "cold-quick" });
  });

  test("arrow keys on tiles with none picked go to the first or the last", () => {
    expect([tileStep(-1, 1, 4), tileStep(-1, -1, 4), tileStep(0, -1, 4), tileStep(3, 1, 4), tileStep(1, 1, 4)]).toEqual([0, 3, 3, 0, 2]);
  });
});
