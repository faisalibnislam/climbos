// What a program is told of a test that was met part by part: who stayed, or for what nobody can leave, the answers that were counted. The same counts as the report draws, by visitor.
// Of the work itself it holds the titles of its parts and nothing else.
import { byParts, completed, countedIn, endTitle, factsOf, glance, ideaSaid, onShelf, pricesSaid, staying, toTheEnd, UNSURE_PRICES, type PricesSaid, type Run, type Where } from "@climbos/engine";

const tenth = (n: number) => (n ? Math.round(n * 10) / 10 : null);
function whoStayed(run: Run) {
  const all = staying(run), looked = completed(run).filter((v) => v.picked !== undefined);
  return {
    people: all[0]?.here ?? 0, got_to_the_end: toTheEnd(run).length,
    // First contact is made in the app, and a work that was prepared there keeps it.
    ...(looked.length ? { first_look: { saw_it_among_others: looked.length, would_pick_it: looked.filter((v) => v.picked).length } } : {}),
    parts: all.map((s) => ({
      number: s.part, title: s.title, still_there: s.here,
      stopped: s.left.map((id) => { const v = run.visits.find((x) => x.id === id)!; return { visitor: id, why: endTitle(run, v), said: v.steps.find((x) => x.part === s.part)!.act.comment }; }),
      /** From 1 to 5, or null where nobody was asked. */ want_to_go_on: tenth(s.want), mood: tenth(s.mood),
    })),
  };
}
const range = (r: { low: number; middle: number; high: number }) => ({ low: r.low, middle: r.middle, high: r.high });
/** Half of the answers lie between `low` and `high`. */
const prices = (p: PricesSaid | null) => p && {
  note: UNSURE_PRICES,
  ranges: p.ranges.map((r) => ({ currency: r.currency, for: r.per, answers: r.used, of: r.of, ...(r.turned ? { turned_from: { for: r.turned.from, answers: r.turned.answers } } : {}), too_cheap_to_trust: range(r.cheap), good_value: range(r.good), getting_expensive: range(r.dear), too_expensive: range(r.tooDear), would_never_pay: r.never })),
  too_few_for_a_range: p.few.map((f) => ({ currency: f.currency, for: f.per, answers: f.visitors.length })), in_their_words: p.worth,
};
function counts(run: Run, where: Where) {
  const kind = countedIn(run)!;
  if (kind === "look") {
    const g = glance(run)!;
    return { glance: {
      of: g.of, told_rightly_what_it_is: g.understood, kept_the_name: g.name && { people: g.name.kept, others_said: g.name.other }, words: g.words.map((w) => ({ word: w.word, people: w.visitors })),
      /** As somebody said it who may know the language. Worth asking a real speaker. */ meanings_to_check: g.warnings, how_they_say_it: g.said.map((s) => ({ as: s.as, people: s.visitors })), reminds_them_of: g.reminds.map((r) => ({ visitor: r.visitor, said: r.of })),
    } };
  }
  if (kind === "shelf") {
    const s = onShelf(run, where)!, by = new Map(s.things.map((t) => [t.id, t.name]));
    return { shelf: {
      of: s.of, things: s.things.map((t) => ({ name: t.name, yours: t.own, saw_it_first: t.noticed, picked_it_up: t.picked, chose_it: t.chosen })), chose_nothing: s.nothing,
      for_yours: s.why.for, against_yours: s.why.against, why_another: s.why.others.map((o) => ({ visitor: o.visitor, took: by.get(o.thing) ?? null, said: o.said })), why_nothing: s.why.nothing, could_not_find_out: s.missing,
    } };
  }
  const i = ideaSaid(run)!, asked = prices(pricesSaid(run));
  return kind === "idea" ? { idea: { have_this_trouble: i.trouble, use_now: i.uses, would_change_to_it: i.switches, worries: i.worries, missing: i.missing }, prices: asked }
    : { pricing: { plans: i.plans.map((p) => ({ plan: p.plan, people: p.visitors })), none_of_them: i.none, unclear: i.unclear }, prices: asked };
}
/** Nothing for any other test, or before anybody is through. `shared`: a real rival goes by its letter, as in every report that leaves the app. */
export function partsReport(run: Run, where: Where = "team"): object {
  if (!byParts(run) || !completed(run).length) return {};
  if (!countedIn(run)) return { who_stayed: whoStayed(run) };
  return { numbers: factsOf(run).map((f) => ({ what: f.title, people: f.n, of: f.of })), ...counts(run, where) };
}
