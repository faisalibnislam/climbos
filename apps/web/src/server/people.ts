// Writes visitors for an audience. climbOS's own address for Claude makes the call, so it is charged like any other.
import { cut } from "@climbos/cloud/cut";
import { MOST_ASKED } from "@climbos/cloud/sizes";
import "server-only";
import { randomUUID } from "node:crypto";
import { Analyst, askVisitor, batches, ClaudeError, KINDS, startable, StreamReader, translate, Unanswered, type AskedBefore, type Brain, type Persona, type Run, type SubjectType, type Visit, type WorkAct } from "@climbos/engine";
import { CloudError, env } from "./cloud";
import { planFor } from "./world";
import { FROM_NOTES, gatherEvidence, hasNotes, type Notes } from "./evidence";

/** `what` groups the calls of one thing a person did, for the Spending list. */
export type Act = { id: string; label: string; kind: "visitors" | "questions" | "translate" | "assistant" | "search" | "matching" | "rewrite" | "results" | "critics" | "council" | WorkAct };
export const act = (kind: Act["kind"], label: string): Act => ({ id: randomUUID(), label, kind });
/** The cloud's own address for Claude, which answers without waking the runner. Null while CLAUDE_BY=runner sends everything to the runner again. */
export const claudeInCloud = () => (process.env.CLAUDE_BY === "runner" ? null : env("CLOUD_URL"));
/** How long one answer is waited for, in milliseconds: until its first word, and in all. */
export type Limits = { quiet: number; all: number };
/** `limits` is asked for each request. Whoever gives none waits as long as `signal` lets them. */
export function gateway(token: string, team: string, what?: Act, limits?: () => Limits): Brain {
  return {
    async send(request, stops) {
      const wait = limits?.(), over = new AbortController(), signal = wait ? AbortSignal.any([stops, over.signal]) : stops, late = () => over.abort(new Unanswered()), silent = wait && setTimeout(late, wait.quiet), whole = wait && setTimeout(late, wait.all);
      // Leaving lets go of Claude at the other end, where what it wrote until then is paid and the rest of what was set aside is free again.
      try { return await ask(request, signal, () => clearTimeout(silent)); } catch (e) { if (over.signal.aborted && !stops.aborted) throw over.signal.reason; throw e; } finally { clearTimeout(silent); clearTimeout(whole); }
    },
  };
  /** `began` hears that Claude has started to write. That it took the request says little: a call that hangs gets as far as that too. */
  async function ask(request: Parameters<Brain["send"]>[0], signal: AbortSignal, began: () => void): Promise<Awaited<ReturnType<Brain["send"]>>> {
    // The runner still takes what is too large for the cloud.
    const body = JSON.stringify(request), to = (Buffer.byteLength(body) <= MOST_ASKED && claudeInCloud()) || env("RUNNER_URL");
    const response = await fetch(`${to}/v1/messages`, {
      method: "POST", signal, body, headers: { authorization: `Bearer ${token}`, "x-climbos-team": team, "content-type": "application/json", ...(what ? { "x-climbos-act": encodeURIComponent(JSON.stringify(what)) } : {}) },
    }).catch((e: unknown) => { if (signal.aborted) throw e; throw new CloudError("offline", "climbOS couldn’t be reached. Try again in a minute."); });
    if (!response.ok || !response.body) {
      const e = ((await response.json().catch(() => null)) as { error?: { code: string; message: string } } | null)?.error;
      throw new CloudError(e?.code ?? "server", e?.message ?? "climbOS had a problem. Try again in a minute.");
    }
    const reader = new StreamReader();
    let rest = "", cost: number | undefined;
    const decoder = new TextDecoder();
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const l of lines) {
        if (!l.startsWith("data: ")) continue;
        const event = JSON.parse(l.slice(6)) as { type: string; charged?: number; code?: string; message?: string };
        if (event.type === "climbos_error") throw new CloudError(event.code!, event.message!);
        if (event.type === "climbos_charge") cost = (event.charged ?? 0) / 1e6;
        else { if (event.type.startsWith("content_block_")) began(); reader.read(event as Parameters<StreamReader["read"]>[0]); }
      }
    }
    return { ...reader.reply, cost };
  }
}
/** What went wrong at Claude, in words for the person who asked. */
export async function plainly<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (e) {
    if (e instanceof ClaudeError) throw new CloudError(e.needs ?? "claude", e.message);
    throw e;
  }
}
export const answerOf = (token: string, team: string, model: string, run: Run, visit: Visit, before: AskedBefore[], question: string, signal: AbortSignal, out?: (text: string) => string) => plainly(() => askVisitor(gateway(token, team, act("questions", "Asked a visitor a question")), model, run, visit, before, question, signal, out));
/** Four requests at a time. `keep` is called after each, so a cut-off translation goes on from there. */
export async function translateAll(token: string, team: string, model: string, texts: string[], language: string, signal: AbortSignal, keep: (words: Record<string, string>) => Promise<void>) {
  const waiting = batches(texts), done: Record<string, string> = {}, what = act("translate", `Translated a report into ${language}`);
  let last = Promise.resolve();
  await plainly(async () => { await Promise.all(Array.from({ length: 4 }, async () => {
    for (let b = waiting.shift(); b; b = waiting.shift()) { Object.assign(done, await translate(gateway(token, team, what), model, b, language, signal)); last = last.then(() => keep({ ...done })); await last; }
  })); });
}
/**
 * The engine's kind for a test of something other than a website, so people are written and described for it. A website test passes no kind at all,
 * so its requests stay exactly as they were.
 */
/** A type of test people may be written for, as asked: only one that can be started and isn't a website. */
export const testType = (t: unknown): SubjectType | undefined => (typeof t === "string" && t !== "website" && startable(t) ? t : undefined);
export const kindArgs = (type?: SubjectType) => { const kind = type && type !== "website" ? KINDS[type] : undefined; return kind ? [kind] as const : ([] as const); };
export async function describePeople(token: string, team: string, people: Persona[], model: string, signal: AbortSignal, type?: SubjectType) {
  return await plainly(async () => await new Analyst(gateway(token, team, act("visitors", "Described a visitor group")), model, signal).describe(people, ...kindArgs(type)));
}
/** Keeps each written field within what a saved group allows. */
export const fitPeople = (people: Persona[]) => people.map((p) => ({ ...p, name: cut(p.name, 80), gender: cut(p.gender, 40), country: cut(p.country, 80), language: cut(p.language, 80), occupation: cut(p.occupation, 120), temperament: cut(p.temperament, 600) }));
/** Writes people for an audience. With customer notes, `basedOn` is the one line the group keeps about them. */
export async function writePeople(token: string, team: string, audience: string, count: number, model: string, signal: AbortSignal, notes?: Notes, type?: SubjectType, /** A country, by its code: they then follow its public statistics. */ country?: string): Promise<{ people: Persona[]; basedOn?: string }> {
  const plan = country === undefined ? undefined : planFor(country, count);
  if (country !== undefined && !plan) throw new CloudError("invalid", "Choose a country from the list.");
  const from = hasNotes(notes) ? await gatherEvidence({ token, team }, notes!, signal) : null;
  return await plainly(async () => {
    const people = await new Analyst(gateway(token, team, act("visitors", `Created ${count === 1 ? "1 visitor" : `${count} visitors`}`)), model, signal).people(audience.trim() || (plan ? "" : FROM_NOTES), count, randomUUID, from?.text, plan ? kindArgs(type)[0] ?? KINDS.website : kindArgs(type)[0], plan);
    return { people: fitPeople(people), ...(from ? { basedOn: from.basedOn } : {}) };
  });
}
