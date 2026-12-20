// What a program can do with a team's tests. The public API and the remote MCP both run on this.
import "server-only";
import { randomUUID } from "node:crypto";
import { explain, VERDICTS, type Verdict } from "@climbos/email";
import { DOLLAR } from "@climbos/cloud/money";
import type { Args, Result } from "@climbos/cloud/client";
import { cloud, CloudError, site } from "./cloud";
import { builtIn, isComplete, sideNames, versus } from "@climbos/engine";
import { answerOf } from "./people";
import { pairOf } from "./report";
import { assemble, retest, startTest, summaryOf, type StartInput } from "./tests";

export type Who = { token: string; source: "api" | "mcp" | "web"; /** Needed for a signed-in person. Keys and connected apps belong to one team. */ team?: Args<"web", "teams.get">["team"] };
type Summary = Omit<Result<"web", "runs.list">[number], "cost" | "house">;
const dollars = (micro: number) => Math.round(micro / 10_000) / 100;

/** One test as programs see it. Money is in dollars of credit. */
export const shape = (r: Summary) => ({
  id: r.uuid, website: r.host, status: r.status, paused_because: r.pause ?? null, created_at: new Date(r.date).toISOString(), updated_at: new Date(r.updatedAt).toISOString(),
  visitors: r.visitors, visitors_done: r.done, score: r.score === null ? null : Math.round(r.score), headline: r.headline, charged_usd: dollars(r.charged), spend_limit_usd: dollars(r.limit),
  kind: r.kind, folder: r.folder, schedule: r.schedule, comparison: r.pair && { id: r.pair, side: r.side === 0 ? "yours" : "other", what: r.relation },
});
const all = (w: Who) => ({ token: w.token, team: w.team ?? null });

export async function start(w: Who, input: StartInput, key?: string) {
  return shape(await startTest({ ...all(w), source: w.source, key }, input, await cloud("models.ofTeam", all(w))));
}
/** One question to one visitor of a finished test. */
export async function ask(w: Who, uuid: string, visitor: string, question: string, signal: AbortSignal) {
  const asked = question.trim();
  if (!asked || asked.length > 500) throw new CloudError("invalid", "Send a question of 1 to 500 characters.");
  const which = { ...all(w), uuid }, [stored, before, { use, team }] = await Promise.all([cloud("runs.get", which), cloud("afterwards.questions", which), cloud("models.ofTeam", all(w))]);
  const run = assemble(stored), name = visitor.trim().toLowerCase(), visit = run.visits.find((v) => v.id.toLowerCase() === name || v.persona.name.toLowerCase() === name);
  if (!visit || !isComplete(visit)) throw new CloudError("not_found", "No visitor of this test with that name finished the visit.");
  const answer = await answerOf(w.token, team, use.questions, run, visit, before.filter((q) => q.visit === visit.id), asked, signal);
  await cloud("afterwards.answered", { ...which, visit: visit.id, question: asked, answer });
  return { visitor: visit.persona.name, answer };
}
export async function compare(w: Who, id: string) {
  const { a, b, relation } = await pairOf(all(w), id), v = versus(a, b), [first, second] = sideNames(a, b, relation);
  return v && {
    what: relation, sides: [first, second], too_close_to_call: v.close, scores: v.rows.map((r) => ({ what: r.title, first: Math.round(r.a), second: Math.round(r.b) })), counts: v.counts.map((c) => ({ what: c.title, first: c.a, second: c.b })),
    visitors_who_finished_both: v.people.length, rated_first_higher: v.preferred[0], rated_second_higher: v.preferred[1], problems: { first: a.analysis!.findings.map((f) => f.title), second: b.analysis!.findings.map((f) => f.title) },
  };
}
export async function folders(w: Who) { return (await cloud("folders.list", all(w))).map((f) => ({ id: f.id, name: f.name })); }
export async function list(w: Who, o: { before?: number; limit?: number }) { return (await cloud("runs.list", { ...all(w), ...o })).map(shape); }
export async function get(w: Who, uuid: string) {
  const r = await cloud("runs.get", { ...all(w), uuid });
  return { ...shape(r), result: summaryOf(assemble(r)) };
}
export async function control(w: Who, uuid: string, command: "pause" | "resume" | "finish" | "cancel", limit?: number) {
  return shape(await cloud("runs.control", { ...all(w), uuid, command, limit: limit === undefined ? undefined : Math.round(limit * DOLLAR) }));
}
export async function share(w: Who, uuid: string) { const s = await cloud("shares.create", { ...all(w), uuid }); return { url: s.host ? `https://${s.host}/${s.share}` : `${site()}/r/${s.share}` }; }
export const remove = (w: Who, uuid: string) => cloud("runs.remove", { ...all(w), uuid });
export const unshare = (w: Who, uuid: string) => cloud("shares.remove", { ...all(w), uuid });
export async function balance(w: Who) { const b = await cloud("credits.balance", all(w)); return { balance_usd: dollars(b.balance), set_aside_usd: dollars(b.held) }; }
export async function sets(w: Who) {
  const saved = (await cloud("runs.sets", all(w))).map((s) => ({ id: s.id, name: s.name, people: s.count }));
  return [...builtIn.map((b) => saved.find((s) => s.id === b.id) ?? { id: b.id, name: b.name, people: b.people.length }), ...saved.filter((s) => !builtIn.some((b) => b.id === s.id))];
}
/** What the tests of a website found, followed from test to test. */
export async function problems(w: Who, host?: string) {
  return (await cloud("problems.list", { ...all(w), host: host?.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "") || undefined })).map((p) => ({
    id: p.key, website: p.host, title: p.title, area: p.area, severity: p.severity, fix: p.fix, state: p.state, fixed_by: p.how, seen_again_after_fix: p.back, tests_that_saw_it: p.times, tests_since_that_did_not: p.missed,
    first_seen: new Date(p.first).toISOString(), last_seen: new Date(p.last).toISOString(), latest_test: p.run, finding: p.finding,
  }));
}
export async function markProblem(w: Who, id: string, fixed: boolean) { const p = await cloud("problems.mark", { ...all(w), key: id, fixed }); return { id: p.key, title: p.title, state: p.state }; }
export async function retestFinding(w: Who, uuid: string, finding: string, most?: number) { const { team } = await cloud("models.ofTeam", all(w)); return shape(await retest({ token: w.token, team, source: w.source }, uuid, finding, most)); }
export async function branding(w: Who) { return await cloud("shares.brand", all(w)); }

// Email verification

type EmailList = Result<"web", "emails.lists">["lists"][number];
type EmailRow = Omit<Result<"web", "emails.rows">["rows"][number], "from">;
export const listShape = (l: EmailList) => ({
  id: l.uuid, name: l.name, status: l.status, total: l.total, checked: l.done, results: l.counts, charged_usd: l.charged / DOLLAR, created_at: new Date(l.date).toISOString(), finished_at: l.finishedAt && new Date(l.finishedAt).toISOString(), deletes_at: new Date(l.deletesAt).toISOString(),
});
export const emailShape = (r: EmailRow) => ({
  email: r.email, result: r.verdict, reasons: r.reasons, explanation: r.reasons[0] ? explain(r.reasons[0], r.email.split("@").at(-1)!).line : null, did_you_mean: r.suggestion,
  disposable: r.disposable, shared_address: r.role, free_provider: r.free, domain_accepts_everything: r.acceptsAll, mail_server: r.mx[0] ?? null, checked_at: r.at && new Date(r.at).toISOString(),
});
/** Checks one address and waits for the answer. Without one in time, `status` is "checking" and the id can be asked again. */
export async function checkEmail(w: Who, email: string, wait = 25_000) {
  const made = await cloud("emails.create", { ...all(w), uuid: randomUUID(), source: w.source, name: "", single: true, addresses: [email] }), until = Date.now() + wait;
  for (;;) {
    const l = await cloud("emails.get", { ...all(w), uuid: made.uuid });
    if (l.status === "finished" || Date.now() > until) return { id: l.uuid, status: l.status, ...emailShape(l.row!), charged_usd: l.charged / DOLLAR };
    await new Promise((go) => setTimeout(go, 700));
  }
}
export async function checkEmails(w: Who, name: string, emails: string[], key?: string) { return listShape(await cloud("emails.create", { ...all(w), uuid: randomUUID(), source: w.source, name, single: false, addresses: emails, key })); }
export async function emailLists(w: Who, limit?: number) { return (await cloud("emails.lists", { ...all(w), limit })).lists.map(listShape); }
export async function emailList(w: Who, uuid: string) { const l = await cloud("emails.get", { ...all(w), uuid }); return { ...listShape(l), ...(l.row ? { address: emailShape(l.row) } : {}) }; }
export async function emailResults(w: Who, uuid: string, o: { result?: string; cursor?: string; limit?: number }) {
  if (o.result && !VERDICTS.includes(o.result as Verdict)) throw new CloudError("invalid", `result: use ${VERDICTS.join(", ")}.`);
  const p = await cloud("emails.rows", { ...all(w), uuid, verdict: o.result as Verdict | undefined, cursor: o.cursor ?? null, count: o.limit ?? 100 });
  return { data: p.rows.map(emailShape), next_cursor: p.cursor };
}
export async function controlEmails(w: Who, uuid: string, command: "stop" | "resume") { return listShape(await cloud("emails.control", { ...all(w), uuid, command })); }
export const removeEmails = (w: Who, uuid: string) => cloud("emails.remove", { ...all(w), uuid });

export const bearer = (r: Request) => /^Bearer (cos_\S+)$/.exec(r.headers.get("authorization") ?? "")?.[1] ?? null;
export const statusOf = (e: CloudError) => ({ signed_out: 401, credit: 402, forbidden: 403, suspended: 403, not_found: 404, taken: 409, slow_down: 429, offline: 503, server: 500 })[e.code] ?? 400;
export async function signedIn(request: Request) {
  const token = bearer(request);
  if (!token) throw new CloudError("signed_out", "Send your API key as Authorization: Bearer cos_live_…");
  await cloud("keys.touch", { token });
  return token;
}
