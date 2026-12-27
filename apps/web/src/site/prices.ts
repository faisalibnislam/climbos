import "server-only";
import { unstable_cache } from "next/cache";
import { rounded } from "@/lib/format";
import { costsOf } from "@/lib/costs";
import { siteCost } from "@/lib/more-cost";
import { cloud } from "@/server/cloud";
import { creditRows, USUAL } from "./made/credits";

export const SIZES = [[5, "A quick look at one page or flow"], [10, "What a new test starts with"], [25, "Enough to compare groups of people"], [50, "Everyone in the ready-made set"]] as const;
/** What a website test of each size is likely to take, in credits. climbOS's current choice of models decides it; only the credits are shown. */
export const prices = unstable_cache(async () => {
  const costs = costsOf(await cloud("models.current", {}).catch(() => USUAL));
  return SIZES.map(([visitors, note]) => ({ visitors, note, credits: rounded(siteCost(costs, visitors)) }));
}, ["site-prices-credits"], { revalidate: 300 });
/** The same for the works on the pages about videos, sound, writing, ideas and competitors, by page. */
export const workPrices = unstable_cache(async () => creditRows(await cloud("models.current", {}).catch(() => USUAL), (await cloud("models.listening", {}).catch(() => null))?.model), ["site-prices-works"], { revalidate: 300 });
