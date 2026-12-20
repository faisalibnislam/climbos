// Starting tests and reading them back, for the web app, the API and MCP.
import "server-only";
import { randomUUID } from "node:crypto";
import { DOLLAR } from "@climbos/cloud/money";
import { completed, everyVisit, hostOf, isPrivate, models, newRun, personas, title, TRAITS, webAddress, withFaces, type Persona, type Run, type Trait, type Visit } from "@climbos/engine";
import { z } from "zod";
import type { Args, Result } from "@climbos/cloud/client";
import { cloud, CloudError } from "./cloud";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
const line = (most: number) => z.string().trim().min(1).max(most);
const trait = z.number().int().min(0).max(100);
export const persona = z.object({
  id: z.string().min(1).max(80), name: line(80), age: z.number().int().min(18).max(100), gender: z.string().max(40), country: line(80), language: z.string().max(80),
  english: z.enum(["native", "fluent", "intermediate", "basic"]), occupation: line(120), income: z.enum(["low", "middle", "high"]), temperament: z.string().max(600),
  device: z.enum(["desktop", "phone"]), face: z.string().regex(/^\d{5}$/).optional(), need: z.enum(["none", "lowVision", "colorBlind", "dyslexia", "limitedMobility", "keyboardOnly"]),
  ...(Object.fromEntries(TRAITS.map((t) => [t, trait])) as Record<Trait, typeof trait>),
});
export const people = z.array(persona).min(1).max(50);

const modelId = z.string().refine((id) => models.some((m) => m.id === id), "Choose one of the listed models.");
export const startInput = z.object({
  url: z.string().max(2000),
  mode: z.enum(["blind", "motivation", "task"]).default("blind"),
  task: z.string().max(1000).default(""),
  devices: z.enum(["mixed", "desktop", "phone"]).default("mixed"),
  /** A saved set. The everyday fifty without one. */
  set: z.string().max(64).optional(),
  count: z.number().int().min(1).max(50).optional(),
  /** Dollars of credit. */
  spendLimit: z.number().min(0.1).max(500).optional(),
  visitorModel: modelId.optional(), reportModel: modelId.optional(), parallel: z.number().int().min(1).max(6).optional(),
});
export type StartInput = z.input<typeof startInput>;
export type Start = Pick<Result<"web", "teams.get">, "defaults" | "use" | "models">;
type TeamId = Args<"web", "runs.create">["team"];
type Source = Args<"web", "runs.create">["source"];

/** The set everyone starts with. A changed copy is stored under the same id the Mac app uses. */
export const EVERYDAY = "built-in";
export const readPeople = (json: string): Persona[] => { try { return people.parse(JSON.parse(json)) as Persona[]; } catch { return []; } };

export async function startTest(who: { token: string; team: TeamId; source: Source; key?: string; signedIn?: boolean }, input: StartInput, { defaults, use, models: chooses }: Start) {
  const found = startInput.safeParse(input);
  if (!found.success) return bad(readable(found.error));
  const i = found.data, url = webAddress(i.url);
  if (!url) return bad("That isn’t a web address.");
  if (isPrivate(url)) return bad("That address is only reachable from your own computer or network. climbOS can only test websites that are open to the internet.");
  if (!chooses && (i.visitorModel || i.reportModel)) return bad("This team can’t choose the AI model. Leave visitor_model and report_model out.");
  if (i.mode === "task" && !i.task.trim()) return bad("Type the task for the visitors.");
  const sets = await cloud("runs.sets", { token: who.token, team: who.team });
  const chosen = sets.find((s) => s.id === (i.set ?? EVERYDAY));
  if (i.set && i.set !== EVERYDAY && !chosen) return bad("That set of visitors doesn’t exist.");
  const all = chosen ? readPeople(chosen.people) : personas;
  if (!all.length) return bad("That set of visitors can’t be read.");
  const uuid = randomUUID(), limit = i.spendLimit ?? defaults.spendLimit / DOLLAR;
  const run = newRun(uuid, {
    url, mode: i.mode, task: i.mode === "task" ? i.task.trim() : "", devices: i.devices, personas: withFaces(all.slice(0, i.count ?? defaults.visitorCount)), signedIn: who.signedIn === true, spendLimit: limit,
    visitorModel: i.visitorModel ?? use.visitors, reportModel: i.reportModel ?? use.report, prepareModel: use.prepare, parallelVisitors: i.parallel ?? defaults.parallel,
  });
  return await cloud("runs.create", {
    token: who.token, team: who.team, uuid, body: JSON.stringify({ ...run, visits: [] }), host: hostOf(url), visitors: run.visits.length,
    limit: Math.round(limit * DOLLAR), date: Date.now(), source: who.source, place: "cloud", key: who.key, signedIn: who.signedIn,
  });
}
/** The names programs use for a test's settings, where they differ from ours. */
const outside: Record<string, string> = { count: "visitors", spendLimit: "spend_limit_usd", set: "visitor_set", visitorModel: "visitor_model", reportModel: "report_model" };
export const readable = (e: z.ZodError) => { const i = e.issues[0]!; return i.code === "custom" ? i.message : `${i.path.map((p) => outside[String(p)] ?? String(p)).join(".") || "The request"}: ${i.message}`; };

export function assemble(stored: { body: string; visits: { visit: string; body: string }[] }): Run {
  const run = JSON.parse(stored.body) as Run;
  run.visits = everyVisit(run.setup, stored.visits.map((v) => JSON.parse(v.body) as Visit));
  return run;
}
/** What the API and MCP answer for a finished test: the findings, without every step of every visit. */
export function summaryOf(run: Run) {
  return {
    site: run.site ?? null, mode: title("mode", run.setup.mode), task: run.setup.task || null, visitors: run.setup.personas.length, finished: completed(run).length,
    analysis: run.analysis ?? null, technical: run.audit?.checks ?? null, failure: run.failure ?? null,
  };
}
