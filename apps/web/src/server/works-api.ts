// The desk tools for programs. The public API and the remote MCP server both run on this. Nobody outside climbOS is told the brief or what was pasted: only the result, with its short quotes.
import "server-only";
import { deskOf, type WorkTool } from "@climbos/engine";
import type { Result } from "@climbos/cloud/client";
import type { Who } from "./api";
import { cloud, site } from "./cloud";
import { all, bad, credits, hostNamed, idFor, STATUS, yesNo } from "./critics-api";
import { deskFor, DESKS, madeOf, readyTools, startWork, workAgain, workCost } from "./works";

type Line = Result<"web", "desk.list">["works"][number];
const shape = (w: Pick<Line, "uuid" | "tool" | "title" | "host" | "project" | "status" | "createdAt"> & { first: string | null }) => ({
  id: w.uuid, tool: w.tool, name: w.title, project: w.host === null ? null : { id: w.host, name: w.project ?? w.host }, status: STATUS[w.status], /** What it says first, once it has finished. */ do_first: w.first,
  created_at: new Date(w.createdAt).toISOString(), /** For someone signed in to the team. */ url: `${site()}${deskOf(w.tool).home}/results/${w.uuid}`,
});
export async function list(w: Who, o: { tool: unknown; limit: number; project?: string }) {
  const { tool } = deskFor(o.tool), host = o.project === undefined ? null : await hostNamed(w, o.project);
  return (await cloud("desk.list", { ...all(w), tool })).works.filter((x) => host === null || x.host === host).slice(0, o.limit).map(shape);
}
export async function get(w: Who, uuid: string) {
  const s = await cloud("desk.get", { ...all(w), uuid }), m = s.status === "done" ? madeOf(s) : null, brief = Boolean((JSON.parse(s.ask) as { brief?: string }).brief);
  return { ...shape({ ...s, first: m ? m.desk.first(m.made.body) : null }), ...(m?.desk.brief || brief ? { used_brief: brief } : {}), stopped_because: s.status === "stopped" ? s.error : null, result: m ? m.desk.told(m.made) : null };
}
/** `tool` says which one, and the tool itself reads the other fields. */
export async function start(w: Who, b: Record<string, unknown>, key?: string) {
  const { tool, desk } = deskFor(b.tool), estimate = yesNo(b.estimate_only, "estimate_only"), brief = yesNo(b.use_brief, "use_brief"), got = desk.read(b);
  if (b.project !== undefined && typeof b.project !== "string") bad("project: send a name or an id.");
  if (key && key.length > 200) bad("Idempotency-Key: use at most 200 characters.");
  if (estimate) return { started: false as const, estimate: { credits: credits(await workCost(w.token, { team: null, tool, letters: desk.letters(got.ask, got.material) })) } };
  const { team } = await cloud("models.ofTeam", all(w));
  const { uuid } = await startWork(w.token, { team: null, strict: true, uuid: key ? idFor(team, key, `work:${tool}`) : crypto.randomUUID(), tool, ask: b, ...(b.project ? { project: (b.project as string).toWellFormed() } : {}), ...(brief === undefined ? {} : { brief }) });
  return await get(w, uuid);
}
export async function retry(w: Who, uuid: string) { await workAgain(w.token, { team: null, uuid, credit: true }); return await get(w, uuid); }
export async function share(w: Who, uuid: string) { const s = await cloud("desk.share", { ...all(w), uuid, on: true }); return { url: s.host ? `https://${s.host}/${s.share}` : `${site()}/r/${s.share}` }; }
export const unshare = async (w: Who, uuid: string) => { await cloud("desk.share", { ...all(w), uuid, on: false }); };
export const remove = async (w: Who, uuid: string) => { await cloud("desk.remove", { ...all(w), uuid }); };

/** The longest text a field takes. */
const most = (f: { unwrap(): unknown }) => (f.unwrap() as { maxLength?: number | null }).maxLength ?? 0;
/** For a chat app: the tools it may name, what each is for, and every field any of them takes. */
export function offered() {
  const desks = readyTools().map((id) => DESKS[id]!), fields: (typeof desks)[number]["fields"] = {};
  // A field of two tools says what it is for each, and the longer limit holds here. Each tool looks at the length again itself.
  for (const [name, f] of desks.flatMap((d) => Object.entries(d.fields))) { const was = fields[name], wide = was && most(was) >= most(f) ? was : f; fields[name] = was ? wide.describe(`${was.description}. ${f.description}`) : f; }
  return { tools: readyTools() as [WorkTool, ...WorkTool[]], says: desks.map((d) => d.says).join(". "), fields, brief: desks.some((d) => d.brief) };
}
