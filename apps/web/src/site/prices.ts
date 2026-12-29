import "server-only";
import { creditsOf, inCredit, PACKS } from "@climbos/cloud/money";
import { unstable_cache } from "next/cache";
import { estimateReview } from "@climbos/engine";
import { rounded } from "@/lib/format";
import { costsOf } from "@/lib/costs";
import { siteCost } from "@/lib/more-cost";
import { cloud } from "@/server/cloud";
import { creditRows, USUAL } from "./made/credits";

export const SIZES = [[5, "A quick look at one page or flow"], [10, "What a new test starts with"], [25, "Enough to compare groups of people"], [50, "Everyone in the ready-made set"]] as const;
/** The first and the last package, where a credit costs the most and the least. */
export const SMALLEST = PACKS[0], LARGEST = PACKS.at(-1)!;
export type Packs = { price: number; credits: number }[];
/** The profit the platform owner chose in Admin on 2026-12-28. Said only while climbOS can't be asked. */
const CHOSEN = 40;
const LAST: Packs = PACKS.map((price) => ({ price, credits: creditsOf(price, CHOSEN) }));
const packsNow = async (): Promise<Packs> => (await cloud("models.prices", {}).catch(() => null))?.packs ?? LAST;
/** What the packages bring today, as chosen in Admin. Only pages ask for it: inside another saved answer Next.js can lose it for the page that wants both. */
export const packs = unstable_cache(packsNow, ["site-packs"], { revalidate: 300 });
const brings = (all: Packs, price: number) => all.find((p) => p.price === price)?.credits ?? creditsOf(price, CHOSEN);
/** Credits in dollars, bought with this package: "$3.90". Rounded up to ten cents, so it never says less than it takes. */
export const dollarsOf = (credits: number, all: Packs, pack: number = SMALLEST) => { const tens = Math.ceil((credits * pack * 10) / brings(all, pack) - 1e-9); return `$${tens % 10 ? `${Math.floor(tens / 10)}.${tens % 10}0` : tens / 10}`; };
/** How much less a credit costs with the largest package than with the smallest, in percent. */
export const lessOf = (all: Packs) => Math.max(0, Math.floor((1 - (LARGEST * brings(all, SMALLEST)) / (brings(all, LARGEST) * SMALLEST)) * 100));
/** How many more credits a dollar buys with this package than with the smallest, in percent. */
export const moreOf = (all: Packs, price: number) => Math.round((brings(all, price) / price / (brings(all, SMALLEST) / SMALLEST) - 1) * 100);
/** What a website test of each size is likely to take: in credits, and in dollars with the smallest package and at the least. climbOS's current choice of models decides it, and no page is told of that. */
export const prices = unstable_cache(async () => {
  const [use, all] = await Promise.all([cloud("models.current", {}).catch(() => USUAL), packsNow()]), costs = costsOf(use);
  return SIZES.map(([visitors, note]) => ({ visitors, note, credits: rounded(siteCost(costs, visitors)) })).map((s) => ({ ...s, dollars: dollarsOf(s.credits, all), least: dollarsOf(s.credits, all, LARGEST) }));
}, ["site-prices-dollars"], { revalidate: 300 });
/** The same for the works on the pages about videos, sound, writing, ideas, competitors, jobs and everyday life, by page. */
export const workPrices = unstable_cache(async () => creditRows(await cloud("models.current", {}).catch(() => USUAL), (await cloud("models.listening", {}).catch(() => null))?.model), ["site-prices-works"], { revalidate: 300 });
/** What four marketing critics are likely to take for one web page of a usual length, as New review says it before the page is read. */
export const reviewPrice = unstable_cache(async () => {
  const [use, all] = await Promise.all([cloud("models.current", {}).catch(() => USUAL), packsNow()]), e = estimateReview(use, { seats: 4, letters: 6000, shots: 5 }), credits = Math.ceil(inCredit(e.dollars, e.requests) * 100);
  return { credits, dollars: dollarsOf(credits, all) };
}, ["site-price-review"], { revalidate: 300 });
