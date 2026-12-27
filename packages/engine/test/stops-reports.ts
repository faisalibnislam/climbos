// A made-up shop as a finished website test and the one before it, for the tests of "What stops people buying" and "Promised and found". Nothing here is real.
import { ENGINE_VERSION, newVisit, personas, settle, type Analysis, type Finding, type Intent, type KeptPromise, type Leave, type Mood, type Run, type Setup, type Step, type Stops, type Visit } from "../src/index.ts";

const SITE = "https://tidemill.example";
/** Its pages, by the letter the visits below are written with. */
export const PAGES = { h: ["/", "Tidemill Candles"], c: ["/candles", "All candles | Tidemill Candles"], p: ["/candles/harbour", "Harbour | Tidemill Candles"], b: ["/basket", "Basket | Tidemill Candles"], d: ["/delivery", "Delivery | Tidemill Candles"] } as const;
type Letter = keyof typeof PAGES;
type Seen = { way: string; says: string[]; feels: Mood[]; expects: string; kept: KeptPromise["answer"]; different?: string; on?: string; stop: [what: string, page: string][]; intent: Intent; left: Leave; forThem?: false; marks: [clarity: number, ease: number, trust: number, back: number] };
const SHIP = "Shipping costs only show at the last step", BACK = "Nothing says how to send it back", REVIEWS = "Nobody who bought one says anything about it";
const VISITS: Seen[] = [
  { way: "hcpb", says: ["Candles that smell like the sea. Nice.", "Free delivery, it said. Good.", "Harbour sounds like the one.", "Eight dollars for shipping? The first page said free."], feels: ["interested", "interested", "interested", "frustrated"], expects: "Candles with free delivery", kept: "broken", different: "Shipping costs $8 unless I spend $60", on: "Basket", stop: [["Shipping was $8 at the end, after it said free", "Basket"], ["I don’t see how to return one", "Harbour"]], intent: "unlikely", left: "too_expensive", marks: [4, 4, 2, 2] },
  { way: "hcpb", says: ["A candle shop.", "Lots of them, with prices. Good.", "I’d like to know if others like it.", "So the total is higher than I thought."], feels: ["neutral", "interested", "neutral", "neutral"], expects: "To look at candles and see what they cost", kept: "kept", stop: [["The shipping cost comes far too late", "Basket"], ["No reviews at all", "Harbour"]], intent: "maybe_later", left: "satisfied", marks: [5, 4, 3, 3] },
  { way: "hpd", says: ["Hand-poured, for tomorrow’s birthday maybe.", "Looks right. When does it come?", "Up to three weeks? It said fast delivery."], feels: ["interested", "interested", "frustrated"], expects: "To get a present here within a few days", kept: "broken", different: "Every candle is poured to order and takes up to three weeks", on: "Delivery", stop: [["It takes up to three weeks", "Delivery"]], intent: "no", left: "not_for_me", marks: [4, 4, 3, 2] },
  { way: "hcp", says: ["Pretty.", "Which one is strong and which is light?", "No idea how strong it smells."], feels: ["interested", "neutral", "confused"], expects: "Help with picking a scent", kept: "partly", different: "Scents are named, but nothing says how strong each one is", on: "All candles", stop: [["Not one review from someone who bought it", "Harbour"]], intent: "maybe_later", left: "confused", marks: [3, 3, 3, 3] },
  { way: "hcpb", says: ["OK, candles.", "I like the plain ones.", "In the basket.", "There’s the shipping. Hm. Still fine."], feels: ["neutral", "interested", "interested", "neutral"], expects: "To buy a candle", kept: "kept", stop: [["Shipping only shows once I’m in the basket", "Basket"], ["Can I send it back?", "Basket"]], intent: "act_now", left: "satisfied", marks: [5, 5, 4, 4] },
  { way: "hcpb", says: ["Nice photos.", "Good, prices.", "I’d take this one.", "Eight more dollars. I’d have liked to know."], feels: ["interested", "interested", "interested", "suspicious"], expects: "A small shop with its own candles", kept: "kept", stop: [["I only learn the shipping price at the very end", "Basket"]], intent: "maybe_later", left: "lost_trust", marks: [4, 4, 2, 3] },
  { way: "h", says: ["Candles give me a headache. Not for me."], feels: ["bored"], expects: "Scented candles", kept: "never_checked", stop: [], intent: "no", left: "not_for_me", forThem: false, marks: [4, 3, 3, 1] },
  { way: "hcp", says: ["Looks like a nice shop.", "Oh, refills too.", "I’ll come back for this one."], feels: ["interested", "delighted", "delighted"], expects: "Candles made by hand", kept: "kept", stop: [], intent: "act_now", left: "satisfied", marks: [5, 5, 4, 5] },
];
const PEOPLE = [0, 1, 2, 3, 4, 6, 7, 8].map((n) => personas[n]!);
const setup: Setup = { url: SITE, mode: "blind", task: "", devices: "mixed", personas: PEOPLE, signedIn: false, spendLimit: 5, visitorModel: "claude-opus-5-5", reportModel: "claude-opus-5-5", parallelVisitors: 3 };
const id = (n: number) => `V${String(n + 1).padStart(2, "0")}`;
function visited(s: Seen, n: number): Visit {
  const steps = [...s.way].map((l, i): Step => {
    const [path, title] = PAGES[l as Letter], last = i === s.way.length - 1;
    return { index: i, url: SITE + path, pageTitle: title, screenshot: `${id(n)}-${String(i).padStart(2, "0")}.jpg`, nothingHappened: false, scrolled: 0, pageHeight: 1800, windowHeight: 800,
      act: { comment: s.says[i]!, mood: s.feels[i]!, issue: "", action: last ? "leave" : "click", target: last ? "" : "Harbour", x: 300, y: 300, text: "", count: 1, leave_reason: last ? s.left : "not_leaving", ...(i ? {} : { expects: s.expects }) } };
  });
  const [clarity, ease, trust, would_return] = s.marks;
  return { ...newVisit(id(n), PEOPLE[n]!, PEOPLE[n]!.device), status: { finished: {} }, steps, leaveReason: s.left, patienceLeft: 50, interview: { purpose: "A shop for scented candles", could_do: ["Buy a candle"], clarity, ease, trust, would_return, intent: s.intent, task_outcome: "not_applicable", best: "The pictures", worst: s.says.at(-1)!, trust_reason: "", confusing_words: [], one_change: "Say what shipping costs",
    for_them: s.forThem ?? true, objections: s.stop.map(([what, page]) => ({ what, page })), kept_promise: { answer: s.kept, different: s.different ?? "", page: s.on ?? "" } } };
}
const finding = (title: string, visitors: number[], step: number, o: Partial<Finding> = {}): Finding => ({ id: "", title, area: "pricing", severity: "high", effort: "small", detail: "The first page promises free delivery. The $8 for smaller orders only shows in the basket.", recommendation: "Say “Free delivery from $60” wherever delivery is mentioned.", visitors: visitors.map(id), evidence: visitors.slice(0, 2).map((v) => ({ visitor: id(v), step })), ...o });
/** `said` finds what each group holds by the words people used. */
const grouped = (visits: Visit[], all: [what: string, said: RegExp, was?: string][]): Stops["groups"] => all.map(([what, said, was]) => ({ what, said: visits.flatMap((v) => v.interview!.objections!.flatMap((o, n) => (said.test(o.what) ? [{ visitor: v.id, n }] : []))), ...(was ? { was } : {}) }));
function reported(name: string, date: string, seen: Seen[], groups: [string, RegExp, string?][], o: Partial<Run> = {}): Run {
  const visits = seen.map(visited);
  const analysis: Analysis = {
    headline: "People like the candles, and shipping costs catch them at the last step", summary: "Everyone understood that this is a candle shop and most found one they liked. Those who got to the basket were surprised by the shipping costs, because the first page speaks of free delivery.",
    understood: visits.map((v) => v.id), features: [{ name: "Shop by scent", primary: true, visitors: visits.slice(0, 6).map((v) => v.id) }, { name: "Refills", primary: false, visitors: [id(7)] }],
    findings: [finding("Shipping costs show up only in the basket", [0, 1, 4, 5], 3), finding("Three weeks of waiting is said on one page only", [2], 2, { area: "content", severity: "medium", detail: "Candles are poured to order. Only the delivery page says that this takes up to three weeks.", recommendation: "Say on each candle when it leaves the shop." })],
    strengths: [{ title: "Prices are on every candle", detail: "People saw at once what each one costs.", visitors: [id(1), id(5)] }], groupNotes: [], earlier: [], checkWithPeople: ["Would people pay for faster delivery?"],
    stops: { wants: "buying", groups: grouped(visits, groups), foundAt: [{ visitor: id(0), step: 3 }, { visitor: id(2), step: 2 }, { visitor: id(3), step: 1 }] },
  };
  const run: Run = { id: name, date, setup, status: "finished", visits, spent: 1.4, engine: { version: ENGINE_VERSION, prompts: "p", models: {} }, site: { name: "Tidemill Candles", purpose: "Sells hand-poured candles", audience: "People who like scented candles", features: [{ name: "Shop by scent", primary: true }, { name: "Refills", primary: false }] }, audit: { pages: [{ url: SITE, title: "Tidemill Candles", text: "Hand-poured candles. Free delivery.", loadSeconds: 1 }], checks: [] }, analysis, ...o };
  return { ...run, analysis: settle(run, analysis) };
}
/** The shop's test, and the one before it: there more people named the shipping costs, some missed a way to pay, and fewer found what they expected. */
export function sampleStops(): { now: Run; before: Run } {
  const INVOICE = "No way to pay by invoice", late = "Shipping turned up at the end";
  const then = VISITS.map((s, n): Seen => ({ ...s, forThem: undefined, kept: n === 1 || n === 7 ? "kept" : n === 6 ? "never_checked" : "broken", different: "Shipping wasn’t free", on: "Basket", stop: [...(n < 6 ? [[late, "Basket"] as [string, string]] : []), ...(n > 4 ? [["I can’t pay by invoice", "Basket"] as [string, string]] : [])], marks: s.marks.map((m) => Math.max(1, m - 1)) as Seen["marks"] }));
  const before = reported("before", "2026-12-12T10:00:00Z", then, [["Shipping comes as a surprise", /shipping/i], [INVOICE, /invoice/]]);
  return { before, now: reported("now", "2026-12-27T10:00:00Z", VISITS, [[SHIP, /shipping/i, "Shipping comes as a surprise"], [BACK, /return one|send it back/], [REVIEWS, /review/i], ["Delivery can take three weeks", /three weeks/]], { previousRun: "before" }) };
}
