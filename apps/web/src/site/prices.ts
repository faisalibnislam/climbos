import "server-only";
import { creditsOf, PACKS } from "@climbos/cloud/money";
import type { ModelUse } from "@climbos/engine";
import { unstable_cache } from "next/cache";
import { rounded } from "@/lib/format";
import { costsOf } from "@/lib/costs";
import { siteCost } from "@/lib/more-cost";
import { cloud } from "@/server/cloud";

const USUAL: ModelUse = { people: "claude-haiku-5-5", prepare: "claude-sonnet-5-5", situations: "claude-haiku-5-5", visitors: "claude-opus-5-5", report: "claude-opus-5-5", check: "claude-opus-5-5", questions: "claude-sonnet-5-5", translate: "claude-sonnet-5-5" };
export const SIZES = [[5, "A quick look at one page or flow"], [10, "What a new test starts with"], [25, "Enough to compare groups of people"], [50, "Everyone in the ready-made set"]] as const;
/** The first and the last package, where a credit costs the most and the least. */
export const SMALLEST = PACKS[0], LARGEST = PACKS.at(-1)!;
/** Credits in dollars, bought with this package: "$3.90". Rounded up to ten cents, so it never says less than it takes. */
export const dollarsOf = (credits: number, pack: number = SMALLEST) => { const tens = Math.ceil((credits * pack * 10) / creditsOf(pack) - 1e-9); return `$${tens % 10 ? `${Math.floor(tens / 10)}.${tens % 10}0` : tens / 10}`; };
/** How much less a credit costs with the largest package than with the smallest, in percent. */
export const LESS = Math.floor((1 - (LARGEST * creditsOf(SMALLEST)) / (creditsOf(LARGEST) * SMALLEST)) * 100);
/** What a website test of each size is likely to take: in credits, and in dollars with the smallest package and at the least. climbOS's current choice of models decides it, and no page is told of that. */
export const prices = unstable_cache(async () => {
  const costs = costsOf(await cloud("models.current", {}).catch(() => USUAL));
  return SIZES.map(([visitors, note]) => ({ visitors, note, credits: rounded(siteCost(costs, visitors)) })).map((s) => ({ ...s, dollars: dollarsOf(s.credits), least: dollarsOf(s.credits, LARGEST) }));
}, ["site-prices-dollars"], { revalidate: 300 });
