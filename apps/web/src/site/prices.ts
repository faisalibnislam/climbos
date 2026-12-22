import "server-only";
import { charge, DOLLAR } from "@climbos/cloud/money";
import { estimate, type ModelUse } from "@climbos/engine";
import { unstable_cache } from "next/cache";
import { cloud } from "@/server/cloud";

const USUAL: ModelUse = { people: "claude-haiku-5-5", prepare: "claude-sonnet-5-5", situations: "claude-haiku-5-5", visitors: "claude-opus-5-5", report: "claude-opus-5-5", check: "claude-opus-5-5", questions: "claude-sonnet-5-5", translate: "claude-sonnet-5-5" };
export const SIZES = [[5, "A quick look at one page or flow"], [10, "What a new test starts with"], [25, "Enough to compare groups of people"], [50, "Everyone in the ready-made set"]] as const;
/** What a website test of each size is likely to take, in credit. climbOS's current choice of models decides it; only the credit is shown. */
export const prices = unstable_cache(async () => {
  const use = await cloud("models.current", {}).catch(() => USUAL);
  return SIZES.map(([visitors, note]) => ({ visitors, note, credit: `$${(charge(estimate(use, visitors) * DOLLAR) / DOLLAR).toFixed(2)}` }));
}, ["site-prices"], { revalidate: 300 });
