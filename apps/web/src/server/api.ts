// What a program can do with a team's tests. The public API and the remote MCP both run on this.
import "server-only";
import { CREDIT, DOLLAR } from "@climbos/cloud/money";
import type { Result } from "@climbos/cloud/client";
import { cloud, CloudError, site } from "./cloud";
import { linkSaid } from "./link-said";
import { builtIn, isComplete, journey, journeySteps, KINDS, messageMatch, sideNames, noGrade, rivalsOut, startable, versionLabels, versionsVerdict, versus, versusMany, withoutRivals, type Analysis, type Run } from "@climbos/engine";
import { journeyNow } from "@/lib/journey";
import { usualMoney } from "@/lib/idea-words";
import { answerOf } from "./people";
import { pairOf } from "./report";
import { chatReport } from "./chat-report";
import { assemble, estimateTest, resultOf, retest, startTest, type StartInput } from "./tests";

export type Who = { token: string; source: "api" | "mcp" };
type Summary = Omit<Result<"web", "runs.list">[number], "cost" | "house" | "more">;
/** Whole credits: what is left is rounded down, and what was used is rounded up. */
const left = (micro: number) => Math.floor(micro / CREDIT), taken = (micro: number) => Math.ceil(micro / CREDIT);
/** A limit in credits as a start takes it, in hundreds. Said here, as the numbers people send are credits. */
export function limitFrom(b: Record<string, unknown>): number | undefined {
  if (b.spend_limit_usd !== undefined) throw new CloudError("invalid", "spend_limit_usd is now credits_limit, in credits. A test of 10 visitors usually takes about 300.");
  const n = b.credits_limit;
  if (n === undefined || n === null) return undefined;
  if (!(typeof n === "number" && n >= 10 && n <= 50_000)) throw new CloudError("invalid", "credits_limit: use a number from 10 to 50,000.");
  return Math.round(n) / 100;
}

/** One test as programs see it. */
export const shape = (r: Summary) => ({
  id: r.uuid, website: r.project ? null : r.host, /** Where it belongs: a website, or a project that is only a name. */ project: { id: r.host, name: r.project ?? r.host },
  /** The website itself, or a type such as coldEmail, which can belong to a website too. */ tested: r.subject ?? r.siteAs ?? "website", name: r.name ?? r.title ?? null,
  /** Who was sent, and the audience test it is part of, whose tests share it. */ group: r.audience && { id: r.audience.set, name: r.audience.name }, study: r.study, status: r.status, paused_because: r.pause ?? null, created_at: new Date(r.date).toISOString(), updated_at: new Date(r.updatedAt).toISOString(),
  /** Its visitors went through a saved copy of the website, from then and with so many pages. Null for a test of the website itself. */ copy: r.copy && { saved_at: new Date(r.copy.savedAt).toISOString(), pages: r.copy.pages },
  /** When the report was ready. Null until then, and for tests from before it was kept. */ finished_at: r.finishedAt ? new Date(r.finishedAt).toISOString() : null, /** Its report, for someone signed in to the team. */ url: `${site()}/app/tests/${r.uuid}`,
  /** How many problems of each kind, and the worst three. A shelf's aren't named here, as its headline isn't. */ problems: r.found ? { ...r.found, top: r.subject === "shelf" ? null : r.found.top } : null,
  visitors: r.visitors, visitors_done: r.done, score: r.score === null ? null : Math.round(r.score), /** A shelf's may name a real rival, so it is told only with the report, where that has its letter. */ headline: r.subject === "shelf" ? null : r.headline, credits_used: taken(r.charged), credits_limit: taken(r.limit),
  kind: r.kind, schedule: r.schedule, comparison: r.pair && { id: r.pair, side: r.relation === "campaign" ? (["ad", "page", "emails"][r.side ?? 0] ?? "other") : r.relation === "adToPage" ? (r.side === 0 ? "ad" : "landing_page") : r.side === 0 ? "yours" : "other", what: r.relation },
});
const all = (w: Who) => ({ token: w.token, team: null });

/** What the API and chat apps send to start a test. `estimateOnly` starts nothing. */
export type ApiStart = Omit<StartInput, "subject" | "versions"> & { subject?: Asked; versions?: Asked[]; estimateOnly?: boolean };
type Asked = NonNullable<StartInput["subject"]> & { /** The id of a work from `works`, in place of a text, a link or files. */ work?: string };
/** An idea or a price list with the money its prices are asked in. `own` leaves everybody their own, as the form's last choice does. */
export function withMoney(s: Asked): Asked {
  if (s.type !== "idea") return s;
  const { currency, ...fields } = s.fields ?? {}, asked = typeof currency === "string" ? currency.trim() : "";
  return { ...s, fields: asked.toLowerCase() === "own" ? fields : { ...fields, currency: asked || usualMoney(String(s.text ?? "")) } };
}
/** A work that was prepared in the app, as its last test had it. A program can't open a file, so this is how it tests one. */
async function prepared(w: Who, s: Asked): Promise<NonNullable<StartInput["subject"]>> {
  if (!s || typeof s !== "object") return s;
  if (s.work === undefined) return withMoney(s);
  const { work, type, ...more } = s;
  if (typeof work !== "string" || !work) throw new CloudError("invalid", "work: use an id from the list of works.");
  // Its pictures and its splitting were made for these words, so another title or price would no longer fit them.
  if (Object.values(more).some((v) => v !== undefined)) throw new CloudError("invalid", "A prepared work is tested as it was prepared, so send only its type and its id.");
  // The visits of that test aren't needed, only its setup.
  const r = await cloud("runs.get", { ...all(w), uuid: work, since: Number.MAX_SAFE_INTEGER }), was = (JSON.parse(r.body) as Run).setup.subject;
  if (!was?.files.length || r.filesGone || !KINDS[was.type]?.reads) throw new CloudError("invalid", "The files of that work were deleted, so prepare it in climbOS again.");
  if (was.type !== type) throw new CloudError("invalid", `That work’s type is ${was.type}, so send that.`);
  return { type, title: was.title, ...(was.text ? { text: was.text } : {}), files: was.files.map((f) => f.asset), fields: was.fields };
}
/** The works that can be tested again by their id, the newest first. */
export const works = async (w: Who) => (await cloud("works.list", all(w))).filter((x) => startable(x.type)).map((x) => ({ id: x.uuid, type: x.type, title: x.title || null, form: x.form, words: x.words, seconds: x.seconds, /** When its files are deleted, or null while its test goes on. */ until: x.until && new Date(x.until).toISOString() }));

export async function start(w: Who, { estimateOnly, ...asked }: ApiStart, key?: string) {
  // Anything else than yes or no would start a test somebody only asked about.
  if ("copy" in asked) throw new CloudError("invalid", "A program can’t start a test on a saved copy. Start it in climbOS.");
  if (estimateOnly !== undefined && typeof estimateOnly !== "boolean") throw new CloudError("invalid", "estimate_only: use true or false.");
  const input: StartInput = { ...asked, ...(asked.subject ? { subject: await prepared(w, asked.subject) } : {}), ...(Array.isArray(asked.versions) ? { versions: await Promise.all(asked.versions.map((v) => prepared(w, v))) } : {}) };
  // Left out in silence, it would be a test with a group, on the team's credit.
  if (input.panel !== undefined) throw new CloudError("invalid", "Panel tests start in climbOS, not here. Leave panel out.");
  const team = await cloud("models.ofTeam", all(w));
  if (estimateOnly) return { started: false as const, estimate: await estimateTest(all(w), input, team) };
  const t = await startTest({ ...all(w), source: w.source, key }, input, team);
  return { ...shape(t), ...(t.takes ? { estimate: t.takes } : {}), ...(t.note ? { note: t.note } : {}) };
}
/** One question to one visitor of a finished test. */
export async function ask(w: Who, uuid: string, visitor: string, question: string, signal: AbortSignal) {
  const asked = question.trim();
  if (!asked || asked.length > 500) throw new CloudError("invalid", "Send a question of 1 to 500 characters.");
  const which = { ...all(w), uuid }, [stored, before, { use, team }] = await Promise.all([cloud("runs.get", which), cloud("afterwards.questions", which), cloud("models.ofTeam", all(w))]);
  // A program reads it as it leaves the app: no real rival on a shelf is named, neither by the visit, nor by what the team asked before, nor in the answer.
  const run = withoutRivals(assemble(stored)), name = visitor.trim().toLowerCase(), visit = run.visits.find((v) => v.id.toLowerCase() === name || v.persona.name.toLowerCase() === name);
  if (!visit || !isComplete(visit)) throw new CloudError("not_found", "No visitor of this test with that name finished the visit.");
  const answer = await answerOf(w.token, team, use.questions, run, visit, before.filter((q) => q.visit === visit.id), asked, signal, rivalsOut(run));
  await cloud("afterwards.answered", { ...which, visit: visit.id, question: asked, answer });
  return { visitor: visit.persona.name, answer };
}
export async function compare(w: Who, id: string) {
  const pair = await pairOf(all(w), id), { relation, sides, counted, names: named } = pair, a = withoutRivals(pair.a), b = withoutRivals(pair.b), more = pair.more.map(withoutRivals), names = named ?? sideNames(a, b, relation, more), [first, second] = names;
  if (relation === "adToPage") {
    const j = journey(a, b), now = j && journeyNow(sides[0], sides[1], { ...j, ad: a }), match = messageMatch(a);
    return j && now && {
      what: relation, sides: [first, second], state: now.state, says: [now.text, now.more].filter(Boolean).join(" "), steps: journeySteps(j).map((s) => ({ what: s.title, people: s.n, of: s.of })),
      people_who_clicked: j.people.filter((p) => p.clicked).map((p) => ({ name: p.persona.name, finished_the_page: p.left !== null, ...(p.aside ? { chose_a_link_under_the_ad: true } : {}), first_words: p.firstWords, left_because: p.left, intent: p.intent })),
      page_repeats_the_search: match && { result: match.result, detail: match.detail }, note: KINDS.searchAd!.caveat,
    };
  }
  // Every number is of every side: with three versions, two of them alone would be counted on other people than the winner is.
  const runs = [a, b, ...more], many = more.length ? versusMany(runs, relation) : null, two = more.length ? null : versus(a, b, counted), told = versionsVerdict(runs, counted);
  if (!many && !two) return null;
  const place = ["first", "second", "third", "fourth"], sided = <T>(all: T[]) => Object.fromEntries(all.map((x, n) => [place[n]!, x])) as { first: T; second: T; third?: T; fourth?: T };
  const v = many ?? { rows: two!.rows.map((r) => ({ title: r.title, values: [r.a, r.b] })), counts: two!.counts.map((c) => ({ title: c.title, values: [c.a, c.b], of: c.of })), people: two!.people, favourite: [...two!.preferred] };
  // Ads and banners are compared by clicks, emails by opens and posts by who liked, commented or shared. An ad or a post with no grade says why.
  const unclear = told.side === null || told.close, by = told.by === "grade" ? {} : { compared_by: told.by, stood_out: unclear ? null : names[told.side!]!, ...(told.alike ? { look_the_same_in_the_list: told.alike.map((i) => names[i]!) } : {}) };
  const labels = relation === "versions" ? versionLabels(runs) : [], missing = runs.flatMap((r, n) => (noGrade(r) ? [{ side: names[n]!, why: noGrade(r)! }] : []));
  return {
    what: relation, sides: runs.map((_, n) => names[n]!), ...(labels.some(Boolean) ? { what_differs: names.map((side, n) => ({ side, shows: labels[n]! })) } : {}), too_close_to_call: unclear,
    scores: v.rows.map((r) => ({ what: r.title, ...sided(r.values.map(Math.round)) })), counts: v.counts.map((c) => ({ what: c.title, ...sided(c.values), of: c.of ?? null })),
    ...(many ? { visitors_who_finished_all: v.people.length } : { visitors_who_finished_both: v.people.length }), ...Object.fromEntries(v.favourite.map((n, i) => [`rated_${place[i]}_${many ? "highest" : "higher"}`, n])),
    problems: sided(runs.map((r) => r.analysis!.findings.map((f) => f.title))), ...by, ...(missing.length ? { no_grade: missing } : {}),
  };
}
/** The newest tests, as many as asked for. A team's very large older tests come in several answers (`more`). */
export async function list(w: Who, o: { before?: number; limit?: number; finishedSince?: number }) {
  const when = (r: { date: number; finishedAt: number | null }) => (o.finishedSince === undefined ? r.date : r.finishedAt!);
  const most = o.limit ?? 100, found = await cloud("runs.list", { ...all(w), ...o });
  for (let last = found.at(-1); last?.more && found.length < most;) {
    // The sides of a comparison share a date and an answer can end between them, so that date is asked for again.
    const at = when(last), had = new Set(found.filter((r) => when(r) === at).map((r) => r.uuid));
    const next = await cloud("runs.list", { ...all(w), ...o, before: at + 1, limit: most - found.length + had.size }), fresh = next.filter((r) => !had.has(r.uuid));
    found.push(...fresh);
    last = fresh.length ? next.at(-1) : undefined;
  }
  return found.map(shape);
}
export async function get(w: Who, uuid: string) {
  const r = await cloud("runs.get", { ...all(w), uuid });
  const { competitor, ...result } = resultOf(r, "shared");
  return { ...shape(r), ...headlineOf(r, result), ...(competitor ? { competitor } : {}), result };
}
const headlineOf = (r: Summary, result: { analysis: Analysis | null }) => (r.subject === "shelf" && result.analysis ? { headline: result.analysis.headline } : {});
/** The same for a chat app, which reads all of it: with the people, and without the checks that passed. */
export async function read(w: Who, uuid: string) {
  const r = await cloud("runs.get", { ...all(w), uuid }), { competitor, ...result } = resultOf(r, "shared");
  return { ...shape(r), ...headlineOf(r, result), ...(competitor ? { competitor } : {}), link: `${site()}/app/tests/${r.uuid}`, result: { ...result, ...chatReport(withoutRivals(assemble(r))) } };
}
export async function control(w: Who, uuid: string, command: "pause" | "resume" | "finish" | "cancel", limit?: number) {
  return shape(await cloud("runs.control", { ...all(w), uuid, command, limit: limit === undefined ? undefined : Math.round(limit * DOLLAR) }));
}
export async function share(w: Who, uuid: string) { return linkSaid(await cloud("shares.create", { ...all(w), uuid })); }
export const remove = (w: Who, uuid: string) => cloud("runs.remove", { ...all(w), uuid });
export const unshare = (w: Who, uuid: string) => cloud("shares.remove", { ...all(w), uuid });
export async function balance(w: Who) { const b = await cloud("credits.balance", all(w)); return { credits: left(b.balance), credits_set_aside: taken(b.held) }; }
export async function sets(w: Who) {
  const rows = await cloud("runs.sets", all(w)), gone = new Set(rows.filter((s) => s.hidden).map((s) => s.id)), saved = rows.map((s) => ({ id: s.id, name: s.name, people: s.count }));
  return [...builtIn.filter((b) => !gone.has(b.id)).map((b) => saved.find((s) => s.id === b.id) ?? { id: b.id, name: b.name, people: b.people.length }), ...saved.filter((s) => !builtIn.some((b) => b.id === s.id))];
}
/** What the tests of a website found, followed from test to test. */
export async function problems(w: Who, host?: string) {
  return (await cloud("problems.list", { ...all(w), host: host?.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "") || undefined })).map((p) => ({
    id: p.key, website: p.project ? null : p.host, project: { id: p.host, name: p.project ?? p.host }, title: p.title, area: p.area, severity: p.severity, fix: p.fix, state: p.state, fixed_by: p.how, seen_again_after_fix: p.back, tests_that_saw_it: p.times, tests_since_that_did_not: p.missed,
    first_seen: new Date(p.first).toISOString(), last_seen: new Date(p.last).toISOString(), latest_test: p.run, finding: p.finding, joined: p.joined.map((j) => ({ id: j.key, title: j.title })),
  }));
}
/** Says that a problem is the same as another of its website, or, without one, that it stands for itself again. */
export async function joinProblem(w: Who, id: string, same: string | null) {
  if (same === null) await cloud("problems.separate", { ...all(w), key: id });
  else await cloud("problems.join", { ...all(w), key: id, into: same });
  return { id, same_as: same };
}
export async function markProblem(w: Who, id: string, fixed: boolean) { const p = await cloud("problems.mark", { ...all(w), key: id, fixed }); return { id: p.key, title: p.title, state: p.state }; }
export async function retestFinding(w: Who, uuid: string, finding: string) { const { team } = await cloud("models.ofTeam", all(w)); return shape(await retest({ token: w.token, team, source: w.source }, uuid, finding, { credit: true })) /* the API always plays on credit */; }
/** Not the team's own look: programs have no use for it, and the address of a font file that only the team may use would be in it. */
export async function branding(w: Who) { const b = await cloud("shares.brand", all(w)); return b && { company: b.company, color: b.color, website: b.website, footer: b.footer, logo: b.logo }; }

export const bearer = (r: Request) => /^Bearer (cos_\S+)$/.exec(r.headers.get("authorization") ?? "")?.[1] ?? null;
export const statusOf = (e: CloudError) => ({ signed_out: 401, credit: 402, forbidden: 403, suspended: 403, not_found: 404, taken: 409, busy: 409, slow_down: 429, offline: 503, server: 500 })[e.code] ?? 400;
/** Whose team a key or connected app belongs to, and what it may do there. */
export async function me(w: Who) { const [t, may] = await Promise.all([cloud("keys.whoami", { token: w.token }), scopes(w.token)]); return { team: { id: t.team, name: t.name }, scopes: may }; }
/** What a key or connected app may do. */
export const scopes = (token: string) => cloud("keys.scopes", { token });
export async function signedIn(request: Request, via: "api" | "mcp" = "api") {
  const token = bearer(request);
  if (!token) throw new CloudError("signed_out", "Send your API key as Authorization: Bearer cos_live_…");
  await cloud("keys.touch", { token, via });
  return token;
}
