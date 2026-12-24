// Starting points for which model does what. Every job can be changed after.
import { jobs, type ModelUse } from "@climbos/engine";

export const allOn = (id: string) => Object.fromEntries(jobs.map((j) => [j.id, id])) as ModelUse;
const haiku = "claude-haiku-5-5", sonnet = "claude-sonnet-5-6", opus = "claude-opus-5-6";
export const PRESETS: { title: string; note: string; use: ModelUse }[] = [
  { title: "Lowest cost", note: "Haiku plays the visitors. Expect it to miss more.", use: { ...allOn(haiku), prepare: sonnet, report: sonnet, check: sonnet } },
  { title: "Balanced", note: "Sonnet plays the visitors, and Opus writes the report.", use: { ...allOn(sonnet), people: haiku, situations: haiku, report: opus } },
  { title: "Recommended", note: "Opus where judgement matters, and cheaper models for the rest.", use: { ...allOn(opus), people: haiku, situations: haiku, prepare: sonnet, questions: sonnet, translate: sonnet } },
];
