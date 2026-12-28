// The home page speaks of everything that can be tested: no word about videos, sound, writing, ideas or battles while they are coming, and all of them once they can be started.
import { prerender } from "react-dom/static";
import type { ReactNode } from "react";
import { COMING } from "@climbos/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f }));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({}) }));
vi.mock("@/server/cloud", () => ({ cloud: async () => { throw new Error("away"); } }));
vi.mock("@/site/state", () => ({ openings: async () => ({ signUp: false, buying: true, api: false }) }));
vi.mock("./state", () => ({ openings: async () => ({ signUp: false, buying: true, api: false }) }));
import Home from "../app/(site)/page";
import Pricing from "../app/(site)/pricing/page";
import All from "../app/(site)/questions/page";
import { arrived } from "./coming";
import { dollarsOf, packs, workPrices } from "./prices";
import { meta } from "./seo";

const html = async (of: Promise<ReactNode>) => new Response((await prerender(await of)).prelude).text();
const words = (s: string) => s.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const NEW = /\b(videos?|songs?|podcasts?|novels?|manuscript|Competitor Battle)\b/i;
afterEach(() => vi.unstubAllEnvs());

describe("while the new kinds are coming", () => {
  it("promises none of them", async () => {
    vi.stubEnv("CLIMBOS_COMING", ""); if (!COMING.length) return;
    expect(words(await html(Home()))).not.toMatch(NEW); expect(words(await html(Pricing()))).not.toMatch(NEW); expect(words(await html(All()))).not.toMatch(NEW);
    expect(meta("/").description).not.toMatch(NEW);
  });
});
describe("once they can be started", () => {
  const open = () => vi.stubEnv("CLIMBOS_COMING", "1");
  it("names them at the top, in the steps and in search results", async () => {
    open(); const text = words(await html(Home())), top = text.slice(0, text.indexOf("Put it in front of people today")), steps = text.slice(text.indexOf("Put it in front of people today")).slice(0, 700);
    expect(top).toMatch(/website, email, video or song/); expect(steps).toMatch(/video, song or manuscript/);
    expect(meta("/").description).toMatch(/video/); expect(meta("/").description!.length).toBeLessThanOrEqual(160); expect((meta("/").title as { absolute: string }).absolute.length).toBeLessThanOrEqual(60);
  });
  it("leads to the page of each, and says what one of each costs", async () => {
    open(); const all = await html(Home()), prices = await workPrices(), text = words(all), from = text.indexOf("Other tests, with 10 people");
    expect(from).toBeGreaterThan(0);
    const packages = await packs(); for (const path of arrived()) { expect(all, path).toContain(`href="${path}"`); expect(prices[path]!.some((r) => text.slice(from, from + 900).includes(r.what) && text.slice(from, from + 900).includes(dollarsOf(r.credits[0], packages))), path).toBe(true); }
  });
  it("answers whether they can hear a song, on the home page and in Questions", async () => {
    open(); for (const p of [Home, All]) { const text = words(await html(p())); expect(text).toMatch(/Do they really watch a video or hear a song\?.{0,120}reads? a description|Do they really watch a video or hear a song\? Not the way you do/); }
  });
  it("lists every kind of work on the pricing page", async () => {
    open(); const text = words(await html(Pricing())), prices = await workPrices();
    for (const rows of Object.values(prices)) for (const r of rows) { expect(text).toContain(r.what); expect(text).toContain(dollarsOf(r.credits[0], await packs())); }
  });
  it("sends people who want to beat a competitor to the battle", async () => { open(); expect(words(await html(Home()))).toContain("Battle your competitors"); });
});
