// How a review by the critics is held against what was put into the piece. Pure functions: nothing here asks Claude, and the tests need no key.
import type { Advice, Take } from "@climbos/engine";
import type { Key, Planted } from "./critics-key.ts";

/** One review of one piece. */
export type Result = { takes: Take[]; advice: Advice; dollars: number; credits: number; seconds: number };
/** `alarms` are points that praise a planted fault or fault something good. `other` counts the changes that quote neither. `first` has the quotes that the advice rests on. */
export type Score = { found: string[]; missed: string[]; praised: string[]; alarms: { critic: string; kind: "praised a fault" | "faulted what is good"; id: string }[]; other: number; first: string[] };
export type Row = { piece: string; scores: Score[]; /** Whether two reviews named the same thing first. Null with fewer than two. */ same: boolean | null; dollars: number; credits: number; seconds: number };
export type Total = { faults: number; found: number; good: number; praised: number; alarms: number; other: number; pairs: number; same: number; dollars: number; credits: number; seconds: number; reviews: number };
export type Keys = Readonly<Record<string, Key>>;

const words = (t: string) => t.toLowerCase().replace(/[‘’]/g, "'").match(/[\p{L}\p{N}$%#']+/gu) ?? [];
/** Whether a quote is about these words: three of them in a row, or all of them when there are fewer. One word such as "free" is about nothing yet. */
export function touches(quote: string, planted: string): boolean {
  const q = words(quote), p = words(planted), need = Math.min(3, p.length);
  if (!need) return false;
  for (let i = 0; i + need <= q.length; i++) for (let j = 0; j + need <= p.length; j++) { let n = 0; while (n < need && q[i + n] === p[j + n]) n++; if (n === need) return true; }
  return false;
}
const about = (quote: string, all: readonly Planted[]) => all.filter((x) => touches(quote, x.words)).map((x) => x.id);

export function scoreOf(r: Pick<Result, "takes" | "advice">, key: Key): Score {
  const points = r.takes.flatMap((t) => t.points.map((p, n) => ({ kind: p.kind, quote: p.quote, ref: `${t.critic} ${n + 1}`, critic: t.critic, bad: about(p.quote, key.faults), good: about(p.quote, key.good) }))), change = points.filter((p) => p.kind === "change"), keep = points.filter((p) => p.kind === "keep");
  const found = key.faults.map((x) => x.id).filter((id) => change.some((p) => p.bad.includes(id)));
  return {
    found, missed: key.faults.map((x) => x.id).filter((id) => !found.includes(id)), praised: key.good.map((x) => x.id).filter((id) => keep.some((p) => p.good.includes(id))),
    alarms: [...keep.flatMap((p) => p.bad.map((id) => ({ critic: p.critic, kind: "praised a fault" as const, id }))), ...change.flatMap((p) => p.good.map((id) => ({ critic: p.critic, kind: "faulted what is good" as const, id })))],
    other: change.filter((p) => !p.bad.length && !p.good.length).length, first: r.advice.rests_on.flatMap((ref) => points.find((p) => p.ref === ref)?.quote || []),
  };
}
/** Whether two reviews named the same thing first: the points their advice rests on are about the same planted words, or quote the same ones. */
export function sameFirst(a: Score, b: Score, key: Key): boolean {
  const ids = (s: Score) => s.first.flatMap((q) => about(q, [...key.faults, ...key.good]));
  return ids(a).some((id) => ids(b).includes(id)) || a.first.some((q) => b.first.some((x) => touches(q, x)));
}
export function rowOf(piece: string, results: readonly Result[], key: Key): Row {
  const scores = results.map((r) => scoreOf(r, key)), sum = (of: (r: Result) => number) => results.reduce((n, r) => n + of(r), 0);
  return { piece, scores, same: scores.length < 2 ? null : sameFirst(scores[0]!, scores[1]!, key), dollars: sum((r) => r.dollars), credits: sum((r) => r.credits), seconds: sum((r) => r.seconds) };
}
export function totalOf(rows: readonly Row[], keys: Keys): Total {
  const each = rows.flatMap((r) => r.scores.map((s) => ({ s, k: keys[r.piece]! }))), sum = <T>(all: readonly T[], of: (x: T) => number) => all.reduce((n, x) => n + of(x), 0);
  return {
    faults: sum(each, (x) => x.k.faults.length), found: sum(each, (x) => x.s.found.length), good: sum(each, (x) => x.k.good.length), praised: sum(each, (x) => x.s.praised.length), alarms: sum(each, (x) => x.s.alarms.length), other: sum(each, (x) => x.s.other),
    pairs: rows.filter((r) => r.same !== null).length, same: rows.filter((r) => r.same).length, dollars: sum(rows, (r) => r.dollars), credits: sum(rows, (r) => r.credits), seconds: sum(rows, (r) => r.seconds), reviews: each.length,
  };
}

/** What a comparison of two reviews got right: `right` of `of` earlier points, and the names of those it got wrong. */
export type Compare = { id: string; right: number; of: number; wrong: string[] };
export function compareOf(id: string, points: readonly { ref: string; now: string }[], key: Readonly<Record<string, string>>): Compare {
  const wrong = Object.entries(key).filter(([ref, now]) => points.find((p) => p.ref === ref)?.now !== now).map(([ref]) => ref), of = Object.keys(key).length;
  return { id, right: of - wrong.length, of, wrong };
}
/** The comparisons of a run in a line, or nothing when it made none. */
export function comparedLine(all: readonly Compare[]): string {
  const right = all.reduce((n, c) => n + c.right, 0), of = all.reduce((n, c) => n + c.of, 0), wrong = all.filter((c) => c.wrong.length).map((c) => `${c.id} ${c.wrong.join(", ")}`);
  return of ? `${"Earlier points judged".padEnd(26)}${right} of ${of} right (${share(right, of)})${wrong.length ? `  wrong: ${[...new Set(wrong)].join("; ")}` : ""}` : "";
}

const share = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "-"), clock = (s: number) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`, each = (n: number, t: Total) => n / Math.max(1, t.reviews);
/** A run in words. With an earlier one, each figure stands beside what it was then, over the pieces that both runs reviewed. */
export function report(rows: readonly Row[], keys: Keys, before: readonly Row[] = []): string {
  const both = rows.filter((r) => before.some((b) => b.piece === r.piece)), now = totalOf(rows, keys), pair = both.length ? [totalOf(before.filter((b) => both.some((r) => r.piece === b.piece)), keys), totalOf(both, keys)] as const : null;
  const line = (name: string, of: (t: Total) => string) => `${name.padEnd(26)}${of(now).padEnd(20)}${pair ? `before ${of(pair[0])}, now ${of(pair[1])}` : ""}`.trimEnd();
  return [
    ...rows.map((r) => `${r.piece.padEnd(16)}found ${r.scores.map((s) => `${s.found.length}/${keys[r.piece]!.faults.length}`).join(", ")}  false alarms ${r.scores.map((s) => s.alarms.length).join(", ")}  ${r.same === null ? "one review" : r.same ? "same first" : "different first"}  missed: ${[...new Set(r.scores.flatMap((s) => s.missed))].join(", ") || "nothing"}`), "",
    ...(pair ? [`Held against the last run over ${both.length} of ${rows.length} pieces.`] : []),
    line("Faults found", (t) => `${t.found} of ${t.faults} (${share(t.found, t.faults)})`), line("False alarms", (t) => `${t.alarms} (${each(t.alarms, t).toFixed(1)} a review)`), line("Good things praised", (t) => `${t.praised} of ${t.good} (${share(t.praised, t.good)})`),
    line("Same thing named first", (t) => `${t.same} of ${t.pairs}`), line("Other changes a review", (t) => each(t.other, t).toFixed(1)), line("Credits a review", (t) => each(t.credits, t).toFixed(1)), line("Time a review", (t) => clock(each(t.seconds, t))),
  ].join("\n");
}
