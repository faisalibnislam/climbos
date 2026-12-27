// Finished tests of works we made up, for the pages about videos, sound, writing, ideas and competitors: a tea shop's film, a song, a novel, a shelf of tea, a subscription and four shops.
// Nobody asked an AI. The visitors are the six of the example report, and the engine counts and draws all of it as it does for a real test, so a page can't show a report nobody gets.
import { ENGINE_VERSION, kindOf, newVisit, personas, settle, workOf, type Analysis, type Finding, type Interview, type Leave, type Material, type Mood, type OwnAnswers, type Run, type Setup, type Step, type Subject, type Visit } from "@climbos/engine";
import { mediaMaterial, stepsFor, type Measured, type Moment } from "@climbos/engine/media";

/** The six of the example report, in its order: Maya, Robert, Priya, Carlos, Ingrid and Kwame. */
export const SIX = ["Maya Thompson", "Robert Hayes", "Priya Nair", "Carlos Mendoza", "Ingrid Solberg", "Kwame Asante"] as const;
const PEOPLE = SIX.map((n) => personas.find((p) => p.name === n)!), id = (n: number) => `V0${n + 1}`;
const MOODS: Record<string, Mood> = { d: "delighted", i: "interested", n: "neutral", b: "bored", c: "confused", s: "suspicious", f: "frustrated" };
const act = (comment: string, mood: Mood = "neutral") => ({ comment, mood, issue: "", action: "go_on" as const, target: "", x: 0, y: 0, text: "", count: 1, leave_reason: "not_leaving" as Leave });
const step = (index: number, more: Partial<Step> & Pick<Step, "act">): Step => ({ index, url: `part:${index + 1}`, pageTitle: "", screenshot: "", nothingHappened: false, ...more });
const EMPTY: Interview = { purpose: "", could_do: [], clarity: 4, ease: 4, trust: 4, would_return: 3, intent: "maybe_later", task_outcome: "not_applicable", best: "", worst: "", trust_reason: "", confusing_words: [], one_change: "Nothing" };

function run(name: string, setup: Partial<Setup>, visits: { steps: Step[]; ends: Leave; after?: Partial<Interview>; more?: Partial<Visit> }[], analysis: Partial<Analysis> & Pick<Analysis, "headline" | "summary">, more: Partial<Run> = {}): Run {
  const whole: Setup = { url: "https://scene.climbos.invalid/", mode: "motivation", task: "", devices: "mixed", personas: PEOPLE, signedIn: false, spendLimit: 5, visitorModel: "chat/a script we wrote", reportModel: "chat/the climbOS team", parallelVisitors: 6, ...setup };
  const made: Run = {
    id: name, date: "2026-12-27T10:00:00Z", setup: whole, status: "finished", spent: 0, engine: { version: ENGINE_VERSION, prompts: "", models: {} }, site: { name, purpose: "", audience: "", features: [] }, audit: { pages: [], checks: [] },
    visits: visits.map((v, n) => ({ ...newVisit(id(n), PEOPLE[n]!, PEOPLE[n]!.device), status: { finished: {} }, steps: v.steps, leaveReason: v.ends, patienceLeft: 40, interview: { ...EMPTY, ...v.after }, ...v.more })),
    analysis: { understood: [], features: [], findings: [], strengths: [], groupNotes: [], earlier: [], checkWithPeople: [], ...analysis }, ...more,
  };
  return { ...made, analysis: settle(made, made.analysis!) };
}
/** One person's way through a work: why they stopped, then for each part how they felt and how much they wanted to go on, and what they muttered at some of them. */
type Way = { ends: Leave; feels: string; wants: number[]; says: Record<number, string>; back?: number };
const PLAIN: Record<string, string> = { d: "Oh, that’s good.", i: "All right, go on.", n: "Fine so far.", b: "My mind is wandering.", c: "Wait, what was that?" };
function work(name: string, subject: Omit<Subject, "title" | "files">, m: Material, ways: Way[], analysis: Parameters<typeof run>[3]): Run {
  return run(name, { subject: { title: name, files: [], ...subject } }, ways.map((w) => ({
    ends: w.ends, after: { would_return: w.back ?? 3 },
    steps: [...w.feels].map((f, i) => step(i, { part: i + 1, pageTitle: m.pieces[i]!.title, screenshot: m.pieces[i]!.stills?.[0] ?? "", act: { ...act(w.says[i + 1] ?? PLAIN[f]!, MOODS[f]), want: w.wants[i]!, ...(i === w.feels.length - 1 && w.ends !== "seen_enough" ? { action: "leave" as const, leave_reason: w.ends } : {}) } })),
  })), analysis, { work: workOf(m) });
}
const finding = (n: number, title: string, f: Pick<Finding, "severity" | "detail" | "recommendation"> & { at: [visitor: number, step: number][] }): Finding => ({ id: `F${n}`, title, area: "content", effort: "small", shown: "yes", severity: f.severity, detail: f.detail, recommendation: f.recommendation, visitors: f.at.map(([v]) => id(v)), evidence: f.at.map(([v, s]) => ({ visitor: id(v), step: s })) });
/** Loudness for each second, as stretches of `[until, level]`. */
const loud = (...parts: [until: number, level: number][]): number[] => parts.flatMap(([until, level], i) => Array.from({ length: until - (parts[i - 1]?.[0] ?? 0) }, (_, n) => Math.round(Math.min(1, level + Math.sin(n * 1.7) * 0.06 + Math.sin(n * 0.6) * 0.04) * 100) / 100));

// ---- A film of 45 seconds

/** What each still shows. `made/film.tsx` draws them. */
export const FILM = [[0, "A kettle whistles"], [3, "The shop’s logo"], [8, "Tessa talks about her grandmother"], [18, "A thermometer in the pot"], [28, "Tea is poured"], [38, "A full cup"]] as const;
const FILMED: Moment[] = FILM.map(([from, seen], i) => ({ from, to: FILM[i + 1]?.[0] ?? 45, seen, said: "", heard: "Music", energy: 3, change: "" }));
const film = () => work("A better cup in 45 seconds", { type: "video", fields: { form: "youtube", seconds: "45" } }, mediaMaterial(FILMED, { seconds: 45, stills: FILM.map(([at], n) => ({ at, name: `film-${n}` })) }), [
  { ends: "bored", feels: "inb", wants: [4, 3, 1], says: { 3: "I came for the tea, not for her grandmother." }, back: 2 },
  { ends: "seen_enough", feels: "innidi", wants: [4, 3, 3, 4, 5, 4], says: { 5: "So I’ve been burning it all these years." }, back: 4 },
  { ends: "seen_enough", feels: "innidd", wants: [4, 2, 3, 4, 5, 5], says: { 4: "Eighty degrees. That I can use." }, back: 5 },
  { ends: "bored", feels: "nb", wants: [3, 1], says: { 2: "Five seconds of logo. I have customers waiting." }, back: 2 },
  { ends: "seen_enough", feels: "iniidi", wants: [4, 3, 4, 4, 5, 4], says: { 3: "I like that she says who taught her." }, back: 4 },
  { ends: "bored", feels: "ib", wants: [4, 1], says: { 2: "I pay for data by the day. Not for this." }, back: 2 },
], { headline: "The kettle gets them in, and the logo sends two of them away", summary: "Everyone stayed past the first three seconds. The logo then stands still for five, and two viewers were gone. Those who reached the thermometer all watched to the end.", findings: [
  finding(1, "Five seconds of logo after the kettle", { severity: "high", at: [[3, 1], [5, 1]], detail: "Nothing happens between 0:03 and 0:08.", recommendation: "Put the logo in a corner while the kettle whistles." }),
  finding(2, "The grandmother comes before the tip", { severity: "medium", at: [[0, 2]], detail: "Ten seconds of family story stand between the question and the answer.", recommendation: "Show the thermometer first and let her tell the story over it." }),
] });

// ---- A song of three minutes and ten seconds

export const SONG = { title: "Last Bus to Larkmoor", by: "The Umberfields", seconds: 190 };
export const songSound: Measured = { loudness: loud([30, 0.34], [62, 0.52], [94, 0.82], [126, 0.26], [158, 0.6], [190, 0.9]), quiet: [], bpm: 88 };
const HEARD = ["A bus door, then a guitar.", "The guitar goes round.", "Still only the guitar.", "The singing starts.", "The chorus, with the whole band.", "Everything drops away but one voice.", "The second verse, with drums.", "The chorus again, with a choir."];
const song = () => work(SONG.title, { type: "song", fields: { form: "vocals", artist: SONG.by, genre: "A long drive home", seconds: String(SONG.seconds) } }, mediaMaterial(stepsFor(SONG.seconds, []).map(([from, to], n) => ({ from, to, seen: "", said: "", heard: HEARD[n]!, energy: 3, change: "" })), { seconds: SONG.seconds, measured: songSound, stills: [] }), [
  { ends: "seen_enough", feels: "inniidid", wants: [4, 3, 3, 4, 5, 4, 4, 5], says: { 5: "That chorus. I turned it up." }, back: 5 },
  { ends: "bored", feels: "nnb", wants: [3, 2, 1], says: { 3: "Does anybody sing in this one?" }, back: 2 },
  { ends: "confused", feels: "nniiic", wants: [3, 3, 3, 4, 4, 2], says: { 6: "Is it over? I went back to work." }, back: 3 },
  { ends: "bored", feels: "nb", wants: [2, 1], says: { 2: "Same guitar twice. Next." }, back: 1 },
  { ends: "seen_enough", feels: "iiniiddd", wants: [4, 4, 3, 4, 4, 5, 5, 5], says: { 6: "Just the one voice. I stopped the car for that." }, back: 5 },
  { ends: "seen_enough", feels: "nnnidnii", wants: [3, 3, 3, 4, 5, 3, 4, 4], says: { 8: "It’s staying in the list for the ride home." }, back: 4 },
], { headline: "People who hear the chorus stay, and two never get that far", summary: "The singing starts at 0:30. Two listeners had skipped by then, and one took the quiet part at 1:34 for the end.", findings: [
  finding(1, "Half a minute without a voice", { severity: "high", at: [[1, 2], [3, 1]], detail: "The guitar goes round until 0:30.", recommendation: "Let the first line come in after the bus door." }),
  finding(2, "The quiet part sounds like the end", { severity: "medium", at: [[2, 5]], detail: "At 1:34 everything stops but one voice.", recommendation: "Keep a soft drum going under it." }),
] });

// ---- A novel in twelve parts

export const NOVEL = { title: "Nine Winters at Ostrey Light", by: "M. Quill" };
export const CHAPTERS = ["First page", "Chapter 1: The Supply Boat", "Chapter 2: Halla", "Chapter 3: A Light Goes Out", "Chapter 4: How the Lamp Works", "Chapter 5: Two Keepers", "Chapter 6: Ice", "Chapter 7: The Man from Lisk", "Chapter 8: Letters", "Chapter 9: Who Rowed Back", "Chapter 10: The Ninth Winter", "Chapter 11: Morning"];
const novel = () => work(NOVEL.title, { type: "story", fields: { form: "novel", line: "Two keepers, one lamp" } }, { v: 1, unit: "words", length: 84_000, pieces: CHAPTERS.map((title, i) => ({ title, from: i * 7000, to: (i + 1) * 7000, text: title })) }, [
  { ends: "bored", feels: "iiinb", wants: [4, 4, 4, 3, 1], says: { 5: "Four pages about a lamp. Where did Halla go?" }, back: 2 },
  { ends: "seen_enough", feels: "niinniiiidid", wants: [3, 4, 4, 3, 3, 4, 4, 4, 4, 5, 4, 5], says: { 10: "I knew it. I read that chapter twice.", 12: "I’ll miss those two." }, back: 5 },
  { ends: "confused", feels: "iiiiniinnc", wants: [4, 4, 4, 4, 3, 4, 4, 3, 3, 1], says: { 10: "Who is the man from Lisk again? I’ve lost him." }, back: 3 },
  { ends: "not_for_me", feels: "nn", wants: [2, 2], says: { 2: "It’s well written. I just don’t read novels." }, back: 1 },
  { ends: "seen_enough", feels: "iiiiiidiiidd", wants: [4, 4, 5, 4, 4, 4, 5, 4, 4, 5, 5, 5], says: { 12: "One lamp and nobody left to light it. Oh." }, back: 5 },
  { ends: "bored", feels: "iinnb", wants: [4, 4, 3, 3, 1], says: { 5: "This is a manual now. I’m getting off." }, back: 2 },
], { headline: "The two keepers hold readers, and the chapter about the lamp lets them go", summary: "Two readers stopped in chapter 4, where the story leaves Halla to explain the lamp. One lost track of the man from Lisk by chapter 9.", findings: [
  finding(1, "Chapter 4 leaves the story to explain the lamp", { severity: "high", at: [[0, 4], [5, 4]], detail: "Four pages about lenses, and neither keeper is in them.", recommendation: "Let Halla repair the lamp while the ship is waiting." }),
  finding(2, "The man from Lisk is hard to place when he returns", { severity: "medium", at: [[2, 9]], detail: "He has one scene in chapter 7 and no name.", recommendation: "Give him a name and something to remember him by." }),
] });

// ---- Tea on a shelf, and what a month of it may cost

const NONE = "none";
/** What each of them saw first, picked up and took, by the letters the engine gives the four: A Coppervane, B Larkmoor, C Quillbeck, D Umberfield. */
const SHOPPED: [first: string, picked: string[], chosen: string, why: string, against?: string][] = [
  ["D", ["D", "B"], "B", "It says when it was picked. The yellow one says nothing."], ["C", ["C"], "C", "It’s the size I always buy."], ["B", ["B", "A"], "B", "I can read where it comes from without turning it round."],
  ["D", ["D"], "D", "Cheapest, and I go through a lot of it.", "Fourteen dollars for a small tin."], ["C", ["C", "B"], "C", "It looks like a present already.", "Pretty, but I can’t tell how many cups are in it."], ["D", ["B"], NONE, "I’d have to know how it tastes first.", "It doesn’t say what it tastes like."],
];
const shelf = () => run("Larkmoor Spring Tea", { mode: "blind", subject: { type: "shelf", title: "Larkmoor Spring Tea", files: [], fields: { form: "packaging", what: "loose tea", price: "$14", rivals: JSON.stringify([{ name: "Coppervane Green", price: "$16" }, { name: "Quillbeck Loose Leaf", price: "$12" }, { name: "Umberfield Breakfast", price: "$9" }]) } } }, SHOPPED.map(([first, picked, chosen, why, against]) => ({
  ends: "seen_enough", after: { would_return: chosen === "B" ? 4 : 3 },
  steps: [["The whole shelf", { first, picked }], ["Close up", { looked: picked.map((thing) => ({ thing, clear: 4, trust: 4, for: "", against: thing === "B" && against ? against : "" })) }], ["The choice", { chosen, why, why_not: against && !picked.includes("B") ? [{ thing: "B", reason: against }] : [] }]].map(([pageTitle, answers], i) => step(i, { part: i + 1, pageTitle: pageTitle as string, act: { ...act(why), answers: answers as OwnAnswers } })),
})), { headline: "Few see the Larkmoor tin first, and most who pick it up like what it says", summary: "One of six saw it first and four picked it up. Two took it, both for the picking date and the farm. What held the others back was the taste, which isn’t on the tin." });

/** Too cheap to trust, good value, getting expensive and too expensive, for one tin a month, in dollars. */
const PRICED: [cheap: number, good: number, dear: number, tooDear: number, worth: string][] = [[4, 9, 14, 20, "About what I spend on two coffees."], [6, 14, 20, 28, "My daughter pays more than that for hers."], [7, 15, 22, 30, "Fair, if I can skip a month."], [5, 10, 16, 22, "I can buy it by the kilo for less."], [8, 18, 25, 35, "I’d give it as a present for that."], [3, 8, 12, 18, "Only if I can stop it on my phone."]];
const prices = () => run("A tin of tea every month", { mode: "blind", subject: { type: "idea", title: "A tin of tea every month", text: "One tin of fresh tea every month.", files: [], fields: { form: "idea", about: "buying tea", per: "month", currency: "USD" } } }, PRICED.map(([cheap, good, dear, tooDear, worth]) => ({
  ends: "seen_enough", steps: [step(0, { part: 1, pageTitle: "The price", act: { ...act(worth), answers: { cheap, good, dear, tooDear, currency: "USD", per: "month", worth, often: "sometimes", switches: "maybe" } } })],
})), { headline: "Around $12 a month sounds fair to this group", summary: "Half of the answers for a fair price lie between $9.25 and $14.75." });

// ---- Four shops

export const SHOPS = [["own", "Larkmoor Tea", "larkmoor.example"], ["quillbeck", "Quillbeck", "quillbeck.example"], ["umberfield", "Umberfield", "umberfield.example"], ["coppervane", "Coppervane", "coppervane.example"]] as const;
/** The websites each buyer opened, in order, what they chose, why, and what another one did better. */
const BOUGHT: [opened: string[], chosen: string | null, why: string, better?: [site: string, what: string]][] = [
  [["quillbeck", "own"], "quillbeck", "It said $4 delivery before I’d even picked a tea.", undefined], [["own", "umberfield"], "own", "They wrap it and they put a card in.", undefined], [["own", "quillbeck", "own"], "quillbeck", "At the other shop delivery turned up in the basket.", ["own", "They say which farm it’s from."]],
  [["umberfield", "coppervane"], null, "Neither could tell me that it’d be here by Friday.", undefined], [["coppervane", "own"], "own", "Four farms, and they name them. That’s a present with a story.", undefined], [["own", "quillbeck"], "quillbeck", "I could see the whole price on my phone.", ["own", "The tins look nicer."]],
];
const battle = () => run("Who gets the present?", { url: "https://larkmoor.example/", battle: { sites: SHOPS.map(([site, name, host]) => ({ id: site, name, url: `https://${host}/`, own: site === "own" })), goal: "A present for a colleague who retires on Friday", budget: "$40", deadline: "Friday" } }, BOUGHT.map(([opened, site, why, better]) => ({
  ends: "satisfied", more: { chose: { site, why, ...(better ? { better: [{ site: better[0], what: better[1] }] } : {}) } },
  steps: opened.map((s, i) => step(i, { site: s, url: `https://${SHOPS.find(([x]) => x === s)![2]}/`, act: act(why) })),
})), { headline: "Quillbeck wins by showing its delivery price first", summary: "Five of six buyers opened Larkmoor or went back to it, and two chose it.", battle: {
  reasons: [{ site: "quillbeck", text: "The delivery price was on the first page", visitors: ["V01", "V03", "V06"] }, { site: "own", text: "It felt like a present: wrapped, with a card, from farms with a name", visitors: ["V02", "V05"] }, { site: null, text: "Nobody promised delivery by Friday", visitors: ["V04"] }],
  better: [{ site: "own", text: "Says which farm the tea is from", visitors: ["V03"] }, { site: "own", text: "Nicer tins", visitors: ["V06"] }],
} });

const ALL = { film, song, novel, shelf, prices, battle };
export type SampleId = keyof typeof ALL;
const kept = new Map<SampleId, Run>();
/** One of them, made once. */
export const sampleRun = (which: SampleId): Run => { const old = kept.get(which) ?? ALL[which](); kept.set(which, old); return old; };
export const readersOf = (r: Run): string => (r.setup.battle ? "buyers" : kindOf(r.setup).readers);
