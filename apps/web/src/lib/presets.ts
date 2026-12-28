// Starting points for which model does what. Every job can be changed after.
import { jobs, type ModelUse } from "@climbos/engine";

export const allOn = (id: string) => Object.fromEntries(jobs.map((j) => [j.id, id])) as ModelUse;
const haiku = "claude-haiku-5-5", sonnet = "claude-sonnet-5-6", opus = "claude-opus-5-6";
/** What does each job well for the least. Playing the visitors was three quarters of what tests cost, so Haiku does that (decided 2026-12-28). */
export const RECOMMENDED: ModelUse = { ...allOn(sonnet), people: opus, situations: opus, visitors: haiku, report: opus };
/** From the cheapest to the dearest. */
export const PRESETS: { title: string; note: string; use: ModelUse }[] = [
  { title: "Lowest cost", note: "Haiku and Sonnet do everything, the report too.", use: { ...allOn(haiku), prepare: sonnet, report: sonnet, check: sonnet } },
  { title: "Recommended", note: "Haiku plays the visitors. Opus writes them, their reasons and the report. Sonnet does the rest.", use: RECOMMENDED },
  { title: "Balanced", note: "As recommended, with Sonnet as the visitors.", use: { ...RECOMMENDED, visitors: sonnet } },
  { title: "Most thorough", note: "Opus plays the visitors and checks the findings. It notices the most.", use: { ...RECOMMENDED, visitors: opus, check: opus } },
];
