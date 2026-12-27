// Finished battles made by hand: a small one of two websites, and one of six with a website that couldn't be visited, one that was busy, and buyers who chose nothing. Nobody asked Claude, and every name in them is made up.
// The tests read them, and `apps/web/scripts/battle-look.ts` draws them to be looked at.
import everyday from "../shared/everyday.json" with { type: "json" };
import { CHOICES, ENGINE_VERSION, newVisit, settle, type Analysis, type BattleSite, type Finding, type Mood, type NotVisited, type Persona, type Run, type Setup, type Step, type Visit } from "../src/index.ts";

const PEOPLE = everyday as unknown as Persona[], MOODS: Record<string, Mood> = { d: "delighted", i: "interested", n: "neutral", b: "bored", c: "confused", s: "suspicious", f: "frustrated" };
const site = (id: string, name: string, url: string, own = false): BattleSite => ({ id, name, url, own });
/** One stop of a buyer: the website, or null for the list, and what they did there. `busy` is a website they pressed that another buyer was on. */
type Stop = [site: string | null, acts: [mood: string, comment: string, did?: string, issue?: string][], busy?: string];
type Buyer = { who: number; way: Stop[]; chose: string | null; why: string; almost?: string; better?: [site: string, what: string][]; unseen?: true };
type Asked = { sites: BattleSite[]; goal: string; budget?: string; deadline?: string; buyers: Buyer[]; analysis: Partial<Analysis> & Pick<Analysis, "headline" | "summary">; notVisited?: NotVisited[] };

export function battled(id: string, a: Asked): Run {
  const own = a.sites.find((s) => s.own)!, personas = a.buyers.map((b) => PEOPLE[b.who]!);
  const setup: Setup = { url: own.url, mode: "blind", task: "", devices: "mixed", personas, signedIn: false, spendLimit: 30, visitorModel: "claude-opus-5-6", reportModel: "claude-opus-5-6", parallelVisitors: 4, battle: { sites: a.sites, goal: a.goal, ...(a.budget ? { budget: a.budget } : {}), ...(a.deadline ? { deadline: a.deadline } : {}) } };
  const visits = a.buyers.map((b, n): Visit => {
    const no = `V${String(n + 1).padStart(2, "0")}`, steps: Step[] = b.way.flatMap(([at, acts, busy]) => acts.map(([mood, comment, target = "", issue = ""]): Omit<Step, "index"> => {
      const s = a.sites.find((x) => x.id === at);
      return { url: s ? `${s.url}${target ? "products" : ""}` : CHOICES, pageTitle: s ? `${s.name}: ${target || "Welcome"}` : "Your list", screenshot: "", nothingHappened: false, ...(at ? { site: at } : {}), ...(busy ? { busy } : {}), act: { comment, mood: MOODS[mood]!, issue, action: target === "list" ? "list" : target ? "click" : "scroll_down", target: target === "list" ? "" : target, x: 300, y: 320, text: "", count: 1, leave_reason: "not_leaving" }, ...(target && target !== "list" ? { point: [300, 320] as [number, number] } : {}) };
    })).map((s, index) => ({ ...s, index, screenshot: `${no}-${index + 1}.jpg` }));
    steps.at(-1)!.act = { ...steps.at(-1)!.act, action: "leave", leave_reason: b.chose ? "satisfied" : "too_expensive" };
    return { ...newVisit(no, personas[n]!, personas[n]!.device), situation: "", status: { finished: {} }, steps, leaveReason: b.chose ? "satisfied" : "too_expensive", patienceLeft: 40,
      chose: { site: b.chose, why: b.why, ...(b.almost ? { almost: b.almost } : {}), ...(b.better ? { better: b.better.map(([s, what]) => ({ site: s, what })) } : {}), ...(b.unseen ? { unseen: true as const } : {}) },
      interview: { purpose: a.goal, could_do: [], clarity: 4, ease: 3, trust: 4, would_return: b.chose ? 4 : 2, intent: b.chose ? "act_now" : "no", task_outcome: b.chose ? "completed" : "gave_up", best: b.why, worst: "Nothing stood out", trust_reason: "", confusing_words: [], one_change: "Nothing" } };
  });
  const analysis: Analysis = { understood: [], features: [], findings: [], strengths: [], groupNotes: [], earlier: [], checkWithPeople: [], ...a.analysis }, gone = new Set(a.notVisited?.map((x) => x.site));
  const run: Run = { id, date: "2026-12-27T10:00:00Z", setup, status: "finished", site: { name: own.name, purpose: a.goal, audience: "", features: [] }, visits, spent: 4.1, engine: { version: ENGINE_VERSION, prompts: "p", models: {} }, audit: { pages: a.sites.filter((s) => !gone.has(s.id)).map((s) => ({ url: s.url, title: s.name, text: `Welcome to ${s.name}`, loadSeconds: 1, site: s.id })), checks: [], ...(a.notVisited ? { notVisited: a.notVisited } : {}) } };
  run.analysis = { ...settle(run, analysis), ...(a.analysis.battle ? { battle: a.analysis.battle } : {}) };
  return run;
}
const finding = (n: number, title: string, severity: Finding["severity"], detail: string, recommendation: string, at: [visitor: string, step: number][], effort: Finding["effort"] = "small"): Finding => ({ id: `F${n}`, title, area: "pricing", severity, detail, recommendation, effort, shown: "yes", visitors: at.map(([v]) => v), evidence: at.map(([visitor, step]) => ({ visitor, step })) });

/** Two websites and four buyers: too few to read as shares. */
export const pair = (): Run => battled("battle-pair", {
  sites: [site("own", "Larkmoor Tea", "https://larkmoor.example/", true), site("a", "Quillbeck", "https://www.quillbeck.example/")],
  goal: "A present for a colleague who retires on Friday", budget: "under $40", deadline: "Friday",
  buyers: [
    { who: 0, way: [[null, [["n", "Two names. The first one, then."]]], ["a", [["i", "It says $4 delivery before I’ve even picked a tea.", "Gift boxes"], ["i", "Thirty-two dollars, and it’s here by Thursday."]]], [null, [["n", "Let me see the other one.", "Larkmoor Tea"]]], ["own", [["n", "Pretty tins.", "Shop"], ["s", "What does delivery cost? I’d have to fill a basket to know.", "", "No delivery price before the basket"]]]], chose: "a", why: "It said $4 delivery before I’d even picked a tea.", almost: "own", better: [["own", "The tins look nicer."]] },
    { who: 2, way: [[null, [["n", "I’ll start at the top."]]], ["own", [["d", "They wrap it and put a card in. Done.", "Gift wrapping"]]]], chose: "own", why: "They wrap it and they put a card in." },
    { who: 3, way: [[null, [["n", "Tea. Fine."]]], ["own", [["c", "I can’t find when it would get here.", "Delivery", "No delivery date on the product page"], ["n", "Back to the list.", "list"]]], ["a", [["i", "“Order by noon, there on Thursday.” That’s what I need."]]]], chose: "a", why: "It told me the day it would arrive.", better: [["own", "Says which farm the tea is from."]] },
    { who: 4, way: [[null, [["n", "Hm."]]], ["a", [["f", "Nothing here under fifty that looks like a present."]]]], chose: null, why: "Neither looked like something I’d give to a person I respect." },
  ],
  analysis: {
    headline: "Quillbeck wins because it names the delivery price and the day",
    summary: "People liked the look of Larkmoor and still went to Quillbeck. The delivery price stood on its first page, and the day of arrival on every product. At Larkmoor both turned up only in the basket.",
    findings: [
      finding(1, "The delivery price is only in the basket", "high", "Someone with a present to send looked for the price of delivery on the product page and didn’t find it.", "Put “Delivery $4, free from $50” under the price of every tin.", [["V01", 4]]),
      finding(2, "Nothing says when it arrives", "high", "The delivery page explains the carrier and no day.", "Show “Order today, there on Thursday” beside the button.", [["V03", 1]], "medium"),
    ],
    strengths: [{ title: "Wrapping with a card", detail: "It turned a tin into a present at once.", visitors: ["V02"] }],
    checkWithPeople: ["Would your customers rather pay more for a present that arrives on a day they choose?"],
    battle: { reasons: [{ site: "a", text: "The delivery price and the day are on the first page", visitors: ["V01", "V03"] }, { site: "own", text: "It comes wrapped, with a card", visitors: ["V02"] }, { site: null, text: "Nothing looked like a present", visitors: ["V04"] }], better: [{ site: "own", text: "Nicer tins", visitors: ["V01"] }, { site: "own", text: "Says which farm it is from", visitors: ["V03"] }] },
  },
});

/** Six websites and ten buyers. One website refused, one was busy when somebody pressed it, and one buyer chose a name they never opened. */
export const six = (): Run => {
  const see = (id: string, ...acts: Stop[1]): Stop => [id, acts], list = (comment = "Next one."): Stop => [null, [["n", comment]]];
  return battled("battle-six", {
    sites: [site("own", "Larkmoor Tea", "https://larkmoor.example/", true), site("a", "Quillbeck", "https://www.quillbeck.example/"), site("b", "Umberfield Fine Teas and Household Provisions", "https://umberfield.example/shop"), site("c", "Coppervane", "https://coppervane.example/"), site("d", "The Tin Kettle", "https://tinkettle.example/"), site("e", "Oldacre & Sons", "https://oldacre.example/")],
    goal: "A present for a colleague who retires on Friday. It should feel personal", budget: "under $40", deadline: "Friday",
    notVisited: [{ site: "e", why: "It refuses automated visits." }],
    buyers: [
      { who: 0, way: [list("Five names. The first."), see("a", ["i", "Four dollars delivery, right at the top.", "Gift boxes"], ["i", "Good, there on Thursday."]), list(), see("own", ["n", "Pretty tins.", "Shop"], ["s", "What does delivery cost?", "", "No delivery price before the basket"]), list(), see("c", ["b", "All of this looks the same."])], chose: "a", why: "It said $4 delivery before I’d even picked a tea.", almost: "own", better: [["own", "The tins look nicer."], ["c", "A longer list of teas."]] },
      { who: 2, way: [list(), see("own", ["d", "They wrap it and put a card in. Done.", "Gift wrapping"])], chose: "own", why: "They wrap it and they put a card in." },
      { who: 3, way: [list(), see("own", ["c", "I can’t find when it would get here.", "Delivery", "No delivery date on the product page"], ["n", "Back to the list.", "list"]), see("a", ["i", "“Order by noon, there on Thursday.” That’s what I need."])], chose: "a", why: "It told me the day it would arrive.", better: [["own", "Says which farm the tea is from."]] },
      { who: 4, way: [list(), see("c", ["n", "Rows and rows.", "Sets"], ["f", "Sixty dollars for the small one?"]), list(), see("d", ["f", "Nothing under fifty here either."])], chose: null, why: "Everything that looked like a present was over forty dollars." },
      { who: 6, way: [list(), see("d", ["i", "Oh, they engrave the lid.", "Engraving"], ["d", "His name on it. That’s the one."]), list("Let me still look."), see("own", ["n", "Nice, but no name on it.", "Shop"])], chose: "d", why: "They put his name on the lid.", almost: "own" },
      { who: 8, way: [[null, [["n", "Umberfield sounds old and good."]], "b"], see("a", ["i", "Clear prices.", "Gift boxes"])], chose: "a", why: "Clear prices, and I was done in two minutes." },
      { who: 15, way: [list(), see("b", ["i", "A lot to read, but I like that they explain it.", "Our teas"], ["n", "No idea which is a present."]), list(), see("own", ["i", "Four farms, and they name them.", "Our farms"])], chose: "own", why: "Four farms, and they name them. That’s a present with a story.", almost: "b", better: [["b", "Explains how to brew each tea."]] },
      { who: 18, way: [list(), see("own", ["f", "The menu covers half of my phone.", "Menu", "The menu stays open over the tins"], ["b", "I’ll try somewhere else.", "list"]), see("d", ["d", "Engraving! For free!", "Engraving"])], chose: "d", why: "Free engraving. Nobody else has that." },
      { who: 21, way: [[null, [["n", "I know what I’d take without looking."]]]], chose: "b", why: "The name sounds like a proper tea merchant.", unseen: true },
      { who: 24, way: [list(), see("a", ["n", "Fine."]), list(), see("own", ["s", "Who are these people? No address anywhere.", "About", "No address or phone number"]), list(), see("c", ["n", "Too much."])], chose: null, why: "I didn’t trust any of them to get it here by Friday.", better: [["a", "Says when it arrives."]] },
    ],
    analysis: {
      headline: "Buyers like your tins, and leave because nothing says when they arrive",
      summary: "Quillbeck won buyers with a delivery price and a day at the top of its first page. The Tin Kettle won two with a name on the lid. Larkmoor was opened more than any other, and most went on because delivery stays unclear until the basket.",
      findings: [
        finding(1, "Nothing says when it arrives or what delivery costs", "critical", "People with a present to send by Friday looked for the day and the price on the product page. Both are only in the basket.", "Put “Delivery $4, there on Thursday” under the price of every tin.", [["V01", 5], ["V03", 1]]),
        finding(2, "The menu stays open over the tins on a phone", "medium", "On a phone the menu covers half of the screen and doesn’t close when it is pressed again.", "Close the menu when somebody presses outside it.", [["V08", 1]]),
        finding(3, "No address or phone number", "medium", "Someone who had never heard of the shop looked for who is behind it.", "Put the shop’s address and a phone number in the footer.", [["V10", 3]], "small"),
      ],
      strengths: [{ title: "The farms have names", detail: "It gave the tin a story to tell.", visitors: ["V07"] }],
      checkWithPeople: ["Do your customers know when they need it before they visit?"],
      battle: { reasons: [{ site: "a", text: "The delivery price and the day are on the first page", visitors: ["V01", "V03", "V06"] }, { site: "own", text: "It feels personal: wrapped, with a card, from farms with a name", visitors: ["V02", "V07"] }, { site: "d", text: "They engrave a name on the lid for free", visitors: ["V05", "V08"] }, { site: null, text: "Nothing under $40 looked like a present", visitors: ["V04"] }, { site: null, text: "Nobody promised Friday in a way they believed", visitors: ["V10"] }, { site: "b", text: "The name sounds like a proper tea merchant", visitors: ["V09"] }],
        better: [{ site: "own", text: "Nicer tins", visitors: ["V01"] }, { site: "own", text: "Says which farm it is from", visitors: ["V03"] }, { site: "c", text: "More teas to choose from", visitors: ["V01"] }, { site: "b", text: "Explains how to brew each tea", visitors: ["V07"] }, { site: "a", text: "Says when it arrives", visitors: ["V10"] }] },
    },
  });
};
