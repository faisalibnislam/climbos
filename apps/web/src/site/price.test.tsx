// What a test costs is said in dollars wherever a visitor looks for it first, worked out from the estimate and the packages, and never typed.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { prerender } from "react-dom/static";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const open = { signUp: false, buying: true, api: false };
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f }));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({}) }));
const away = vi.hoisted(() => ({ packs: null as { price: number; credits: number }[] | null }));
vi.mock("@/server/cloud", () => ({ cloud: async (fn: string) => { if (fn === "models.prices" && away.packs) return { packs: away.packs }; throw new Error("away"); } }));
vi.mock("@/site/state", () => ({ openings: async () => open }));
vi.mock("./state", () => ({ openings: async () => open }));
import Home from "../app/(site)/page";
import Pricing from "../app/(site)/pricing/page";
import All from "../app/(site)/questions/page";
import { dollarsOf, lessOf, moreOf, packs, prices } from "./prices";
import { page } from "./pages";

const html = async (of: Promise<ReactNode>) => new Response((await prerender(await of)).prelude).text();
const words = (s: string) => s.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const facts = (s: string) => [...s.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join(" ");
beforeEach(() => { open.signUp = false; open.buying = true; });

describe("what a test costs in dollars", () => {
  it("is worked out with the smallest package, and with the largest at the least", async () => {
    const all = await packs();
    expect([dollarsOf(220, all), dollarsOf(390, all), dollarsOf(1700, all), dollarsOf(5, all)]).toEqual(["$1.80", "$3.10", "$13.30", "$0.10"]);
    // Rounded up, so it never says less than it takes.
    expect([dollarsOf(390, all, 100), dollarsOf(880, all, 100), dollarsOf(1700, all, 100)]).toEqual(["$2.90", "$6.60", "$12.60"]);
    expect([lessOf(all), ...all.map((p) => moreOf(all, p.price))]).toEqual([5, 0, 4, 5, 5]);
  });
  it("follows the profit chosen in Admin, on every page that names a price", async () => {
    const at20 = [1500, 4660, 7830, 15_750]; away.packs = [10, 30, 50, 100].map((price, n) => ({ price, credits: at20[n]! }));
    try {
      const all = await packs(), ten = (await prices())[1]!, text = words(await html(Pricing()));
      expect([dollarsOf(390, all), dollarsOf(390, all, 100), lessOf(all), ...all.map((p) => moreOf(all, p.price))]).toEqual(["$2.60", "$2.50", 4, 0, 4, 4, 5]);
      expect(ten.dollars).toBe(dollarsOf(ten.credits, all)); for (const n of ["1,500 credits", "4,660 credits", "7,830 credits", "15,750 credits"]) expect(text).toContain(n); expect(text).toMatch(/tests cost\s+4\s*% less/);
      expect(words(await html(Home()))).toContain(`A website test with 10 visitors costs about ${ten.dollars}`);
    } finally { away.packs = null; }
  });
  it("doesn't give the same price twice when the largest package hardly changes it, and says nothing when it changes nothing", async () => {
    const [ten, text] = [(await prices())[1]!, words(await html(Pricing()))];
    expect(ten.least).toBe(ten.dollars);
    expect(text).toMatch(/With the \$100 package, tests cost 5% less\. A long/);
    expect(words(await html(All()))).not.toContain("package the same 10 visitors");
    away.packs = [10, 30, 50, 100].map((price) => ({ price, credits: price * 100 }));
    try { expect(words(await html(Pricing()))).not.toContain("% less"); } finally { away.packs = null; }
  });
  it("goes with every size on the pages", async () => {
    for (const s of await prices()) { expect(s.dollars).toBe(dollarsOf(s.credits, await packs())); expect(s.least).toBe(dollarsOf(s.credits, await packs(), 100)); }
  });
  it("is on the first screen of the home page, with a way to all prices", async () => {
    const ten = (await prices())[1]!, all = await html(Home()), first = all.slice(0, all.indexOf("Put it in front of people today"));
    expect(words(first)).toContain(`A website test with 10 visitors costs about ${ten.dollars}`);
    expect(first).toContain('href="/pricing"');
    // The answer to “What does it cost?” says it too, to people and to search engines.
    expect(words(all)).toMatch(new RegExp(`What does it cost\\?.{0,80}about \\${ten.dollars}`));
    expect(facts(all)).toContain(`about ${ten.dollars}`);
  });
  it("comes before credits on the pricing page", async () => {
    const ten = (await prices())[1]!, text = words(await html(Pricing())), table = text.slice(text.indexOf("What a website test is likely to cost"));
    expect(text.indexOf(ten.dollars)).toBeGreaterThan(0);
    expect(text.indexOf(ten.dollars)).toBeLessThan(text.search(/credits?\b/));
    expect(table.indexOf((await prices())[0]!.dollars)).toBeLessThan(table.indexOf("credits"));
  });
  it("is the first thing Questions answers", async () => {
    const ten = (await prices())[1]!, all = await html(All()), text = words(all);
    expect(text.indexOf("What does a test cost?")).toBeGreaterThan(0);
    expect(text.indexOf("What does a test cost?")).toBeLessThan(text.indexOf("How accurate are simulated visitors?"));
    expect(text).toContain(`about ${ten.dollars}`);
    expect(all).toContain('href="/pricing"');
    expect(facts(all)).toContain(`about ${ten.dollars}`);
  });
  it("says that credits can't be bought yet wherever a price stands, while they can't", async () => {
    open.buying = false;
    for (const p of [Home, Pricing, All]) expect(words(await html(p()))).toMatch(/Credits aren’t on sale yet/);
    open.buying = true;
    for (const p of [Home, Pricing, All]) expect(words(await html(p()))).not.toMatch(/on sale yet/);
  });
  it("is never typed by hand", () => {
    for (const f of ["src/app/(site)/page.tsx", "src/app/(site)/pricing/page.tsx", "src/app/(site)/questions/page.tsx", "src/site/parts.tsx", "src/site/made/page.tsx"]) expect(readFileSync(join(import.meta.dirname, "../..", f), "utf8").match(/\$\d/)?.[0], f).toBeUndefined();
    expect(page("/pricing").description).toMatch(/dollars/);
  });
});

describe("asking for an invitation", () => {
  const AFTER = /We’ll write when there’s a place/;
  it("says what happens next, beside the button and among the questions", async () => {
    expect(words(await html(Home()))).toMatch(AFTER);
    expect(words(await html(All()))).toMatch(/What happens after I request an invitation\?.{0,200}write to you/);
  });
  it("isn't mentioned once people can sign up themselves", async () => {
    open.signUp = true;
    for (const p of [Home, All]) expect(words(await html(p()))).not.toMatch(/invitation|when there’s a place/i);
  });
});

describe("the menu on a phone", () => {
  it("has Pricing above the four lists, once", () => {
    const text = readFileSync(join(import.meta.dirname, "chrome.tsx"), "utf8"), phone = text.slice(text.indexOf("<Dialog.Popup"), text.indexOf("</Dialog.Popup>"));
    expect(phone.match(/href="\/pricing"/g)).toHaveLength(1);
    expect(phone.indexOf('href="/pricing"')).toBeLessThan(phone.indexOf("menus.map"));
  });
});
