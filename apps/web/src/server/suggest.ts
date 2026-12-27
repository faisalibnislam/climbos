// Suggests who should take part in a test: the team's own groups that fit best, and one new group described for it.
import "server-only";
import { createHash } from "node:crypto";
import { Analyst, builtIn, hostOf, KINDS, type Brain, type Persona, type SubjectType } from "@climbos/engine";
import { cloud, CloudError } from "./cloud";
import type { Args } from "@climbos/cloud/client";
import { landingFields } from "./ad-start";
import { act, gateway, plainly } from "./people";

export type Suggested = { offers: string; picks: { id: string; why: string }[]; fresh: { name: string; who: string; why: string; /** The group it became. */ made?: string } };
export type Suggestion = { /** Nothing was known about it, so nothing is suggested. */ unread: true; about: string } | (Suggested & { about: string; /** Groups that tested it before, and how often. */ tested: Record<string, number>; /** Its real visitors' shares were used. */ traffic: boolean });
export type SuggestAsk = { host: string; type: SubjectType; /** The website's address, for a website test. */ url?: string; /** What was typed or pasted, for anything else. */ words?: string; /** A new line about the customers. Missing keeps the one there is. */ about?: string; again?: boolean; /** The website as it was read when a chat app was asked, so every piece of its answer is about the same page. */ read?: string };
type Who = { token: string; team: Args<"web", "teams.get">["team"]; signal: AbortSignal };
type Asker = Omit<Who, "signal">;

const MOST_WORDS = 6000, MOST_GROUPS = 60;
/** A group in one line: its name, what the team says of it, and who is in it. */
export function groupLine(g: { name: string; about: string }, people: Persona[], tested?: { times: number; last: number }): string {
  const ages = people.map((p) => p.age), by = new Map<string, number>();
  for (const p of people) by.set(p.country, (by.get(p.country) ?? 0) + 1);
  const from = [...by].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c]) => c).join(", "), phones = Math.round((people.filter((p) => p.device === "phone").length / Math.max(1, people.length)) * 100);
  return `${g.name}. ${g.about} ${people.length} people, aged ${Math.min(...ages)} to ${Math.max(...ages)}, from ${from}${by.size > 3 ? " and elsewhere" : ""}, ${phones}% on phones.${tested ? ` Tested it ${tested.times === 1 ? "once" : `${tested.times} times`}, last on ${new Date(tested.last).toISOString().slice(0, 10)}.` : " Hasn't tested it yet."}`;
}
async function groupsOf(who: Asker) {
  const saved = await cloud("runs.sets", { token: who.token, team: who.team }), own = new Map(saved.map((s) => [s.id, s]));
  const all = [...builtIn.filter((b) => !own.has(b.id)).map((b) => ({ id: b.id, name: b.name, about: b.about ?? "", people: b.people, traffic: "" })), ...saved.filter((s) => !s.hidden).map((s) => ({ id: s.id, name: s.name, about: s.about, people: JSON.parse(s.people) as Persona[], traffic: s.traffic }))];
  return all.filter((g) => g.people.length > 0);
}

/** What is known before anybody is asked: the groups, what was kept, and whether that still counts. A new line about the customers is kept here. */
async function known(who: Asker, ask: SuggestAsk) {
  const t = await cloud("teams.get", { token: who.token, team: who.team });
  if (t.role === "viewer") throw new CloudError("forbidden", "Viewers can’t start tests. Ask a member to do it.");
  const at = { token: who.token, team: who.team, host: ask.host, type: ask.type }, had = await cloud("hints.get", at), about = (ask.about ?? had.about).trim().replace(/\s+/g, " ").slice(0, 300), words = (ask.words ?? "").trim().slice(0, MOST_WORDS);
  const mark = createHash("sha256").update(JSON.stringify([1, about, ask.type === "website" ? "" : words])).digest("hex").slice(0, 32), tested = Object.fromEntries(Object.entries(had.tested).map(([id, x]) => [id, x.times]));
  if (ask.about !== undefined && about !== had.about) await cloud("hints.keep", { ...at, about });
  const groups = await groupsOf(who), ids = new Set(groups.map((g) => g.id));
  // Its own real visitors: the newest group matched to them that has tested it.
  const traffic = groups.filter((g) => g.traffic && had.tested[g.id]).sort((a, b) => had.tested[b.id]!.last - had.tested[a.id]!.last)[0]?.traffic ?? "";
  const tell = (s: Suggested): Suggestion => ({ ...s, picks: s.picks.filter((p) => ids.has(p.id)), fresh: s.fresh.made && !ids.has(s.fresh.made) ? { ...s.fresh, made: undefined } : s.fresh, about, tested, traffic: traffic !== "" });
  return { at, about, words, mark, groups, had, traffic, tell, model: t.use.prepare, kept: !ask.again && had.body && had.mark === mark ? tell(JSON.parse(had.body) as Suggested) : null };
}
/** What can be read of it: a website's own page, or what was typed. */
export async function readFor(ask: SuggestAsk): Promise<string> {
  if (ask.type !== "website") return (ask.words ?? "").trim().slice(0, MOST_WORDS);
  if (ask.read !== undefined) return ask.read;
  const page = ask.url ? await landingFields(ask.url) : {};
  return [page.landingTitle, page.landingText].filter(Boolean).join("\n").slice(0, MOST_WORDS);
}
/** Asks `brain` once who fits. */
export async function askSuggested(who: Who, ask: SuggestAsk, brain: Brain, k?: Awaited<ReturnType<typeof known>>): Promise<Suggested> {
  const { groups, had, about, traffic, model } = k ?? (await known(who, ask)), read = await readFor(ask);
  // Those it was never tested with come first, so a long list keeps them.
  const listed = groups.toSorted((a, b) => Number(Boolean(had.tested[a.id])) - Number(Boolean(had.tested[b.id]))).slice(0, MOST_GROUPS).map((g) => ({ id: g.id, line: groupLine(g, g.people, had.tested[g.id]) }));
  return await new Analyst(brain, model, who.signal).audiences({ ...(read ? { page: read } : {}), ...(about ? { about } : {}), ...(traffic ? { traffic } : {}) }, listed, KINDS[ask.type]);
}
/** Keeps an answer, whoever gave it, and says it as the page shows it. */
export async function keepSuggested(who: Asker, ask: SuggestAsk, got: Suggested): Promise<Suggestion> {
  const { at, mark, tell } = await known(who, ask);
  await cloud("hints.keep", { ...at, body: JSON.stringify(got), mark });
  return tell(got);
}
/** What needs nobody to be asked: an answer that was kept, or that nothing is known about it. Null when somebody has to say. */
export async function suggestion(who: Asker, ask: SuggestAsk): Promise<Suggestion | null> {
  const k = await known(who, ask);
  return k.kept ?? (k.about || (await readFor(ask)) ? null : { unread: true, about: k.about });
}
/** What fits, from what was kept when nothing changed. Otherwise one small charge, and the answer is kept. */
export async function suggest(who: Who, ask: SuggestAsk): Promise<Suggestion> {
  const k = await known(who, ask);
  if (k.kept) return k.kept;
  const read = await readFor(ask);
  if (!read && !k.about) return { unread: true, about: k.about };
  const got = await plainly(() => askSuggested(who, { ...ask, read }, gateway(who.token, who.team, act("visitors", suggestLabel(ask))), k));
  await cloud("hints.keep", { ...k.at, body: JSON.stringify(got), mark: k.mark });
  return k.tell(got);
}
export const suggestLabel = (ask: Pick<SuggestAsk, "url">) => `Suggested visitors for ${ask.url ? hostOf(ask.url) : "a test"}`;
/** Remembers that the new group was written, so it is offered as a ready one from then on. */
export async function suggestedMade(who: Omit<Who, "signal">, at: { host: string; type: string; id: string }) {
  const where = { ...who, host: at.host, type: at.type }, { body } = await cloud("hints.get", where);
  if (!body) return;
  const s = JSON.parse(body) as Suggested;
  await cloud("hints.keep", { ...where, body: JSON.stringify({ ...s, fresh: { ...s.fresh, made: at.id } }) });
}
