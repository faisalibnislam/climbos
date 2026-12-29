// Finished tests of works we made up, for the pages about videos, sound, writing, ideas, competitors, jobs and everyday life: a tea shop's film, a song, a novel, a shelf of tea, a subscription, four shops, a CV, a toast and a message.
// Nobody asked an AI. The visitors are the six of the example report, but for the CV, which six of the ready-made people who hire look at, and the engine counts and draws all of it as it does for a real test, so a page can't show a report nobody gets.
import { builtIn, ENGINE_VERSION, kindOf, newVisit, personas, pieces, settle, workOf, type Analysis, type Finding, type Interview, type Leave, type Material, type Mood, type OwnAnswers, type Run, type Setup, type Step, type Subject, type Visit } from "@climbos/engine";
import { mediaMaterial, stepsFor, type Measured, type Moment } from "@climbos/engine/media";

/** The six of the example report, in its order: Maya, Robert, Priya, Carlos, Ingrid and Kwame. */
export const SIX = ["Maya Thompson", "Robert Hayes", "Priya Nair", "Carlos Mendoza", "Ingrid Solberg", "Kwame Asante"] as const;
const PEOPLE = SIX.map((n) => personas.find((p) => p.name === n)!), HIRING = ["Omar Al-Hashimi", "Katarzyna Wolska", "Samira Benali", "Mateus Carvalho", "Philippa Garrow", "Eleanor Whitcombe"].map((n) => builtIn.find((g) => g.id === "hiring")!.people.find((p) => p.name === n)!), id = (n: number) => `V0${n + 1}`;
const MOODS: Record<string, Mood> = { d: "delighted", i: "interested", n: "neutral", b: "bored", c: "confused", s: "suspicious", f: "frustrated" };
const act = (comment: string, mood: Mood = "neutral") => ({ comment, mood, issue: "", action: "go_on" as const, target: "", x: 0, y: 0, text: "", count: 1, leave_reason: "not_leaving" as Leave });
const step = (index: number, more: Partial<Step> & Pick<Step, "act">): Step => ({ index, url: `part:${index + 1}`, pageTitle: "", screenshot: "", nothingHappened: false, ...more });
const EMPTY: Interview = { purpose: "", could_do: [], clarity: 4, ease: 4, trust: 4, would_return: 3, intent: "maybe_later", task_outcome: "not_applicable", best: "", worst: "", trust_reason: "", confusing_words: [], one_change: "Nothing" };

function run(name: string, setup: Partial<Setup>, visits: { steps: Step[]; ends: Leave; after?: Partial<Interview>; more?: Partial<Visit> }[], analysis: Partial<Analysis> & Pick<Analysis, "headline" | "summary">, more: Partial<Run> = {}): Run {
  const people = setup.personas ?? PEOPLE;
  const whole: Setup = { url: "https://scene.climbos.invalid/", mode: "motivation", task: "", devices: "mixed", personas: PEOPLE, signedIn: false, spendLimit: 5, visitorModel: "chat/a script we wrote", reportModel: "chat/the climbOS team", parallelVisitors: 6, ...setup };
  const made: Run = {
    id: name, date: "2026-12-27T10:00:00Z", setup: whole, status: "finished", spent: 0, engine: { version: ENGINE_VERSION, prompts: "", models: {} }, site: { name, purpose: "", audience: "", features: [] }, audit: { pages: [], checks: [] },
    visits: visits.map((v, n) => ({ ...newVisit(id(n), people[n]!, people[n]!.device), status: { finished: {} }, steps: v.steps, leaveReason: v.ends, patienceLeft: 40, interview: { ...EMPTY, ...v.after }, ...v.more })),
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

// ---- A CV, held against the ad for the job

export const JOB = { title: "Head baker", at: "Tunnwick Mill", asks: ["Lead our night shift of five", "Sourdough, croissants and rye", "Order the flour and watch the costs", "A food hygiene certificate"] } as const;
export const CV = {
  name: "Wren Tolland", reach: "wren@tolland.example", about: "Hard-working and passionate team player with great communication skills.",
  jobs: [["Senior baker, Quillbeck Bread", "2022 to now", ["Lead four people on the night shift, 900 loaves a night", "Cut flour waste from 8% to 3% in a year"]], ["Baker, Umberfield Hotel", "2018 to 2022", ["Responsible for breads and pastries"]]], skills: "Sourdough, croissants, rye, puff pastry",
} as const;
/** What each of the six who hire did with it: whether they'd ask this person to talk, what decided it, the marks they gave, and how they felt on the way. */
export const HELD: { intent: Interview["intent"]; feels: string; says: string[]; marks: [clarity: number, ease: number, trust: number, again: number] }[] = [
  { intent: "act_now", feels: "nid", says: ["Baker, seven years. Go on.", "Four people, nights. That’s the job.", "Nine hundred loaves a night. I know what that takes."], marks: [5, 4, 5, 5] },
  { intent: "act_now", feels: "nid", says: ["Let me see the last job first.", "Runs a night shift already.", "Flour waste from 8% to 3%. I’d ask how."], marks: [4, 4, 5, 5] },
  { intent: "maybe_later", feels: "bb", says: ["Passionate team player. So is everyone in this pile.", "There’s a good line further down. I nearly missed it."], marks: [3, 2, 3, 3] },
  { intent: "maybe_later", feels: "nin", says: ["Croissants and rye, good.", "Leads four people. We’d need five.", "Who ordered the flour there? It doesn’t say."], marks: [4, 4, 4, 3] },
  { intent: "unlikely", feels: "nnc", says: ["Looking for the certificate.", "Skills, no.", "We asked for a hygiene certificate. I can’t find one."], marks: [4, 2, 3, 2] },
  { intent: "act_now", feels: "iid", says: ["One page. Thank you.", "Two places in seven years.", "It says what changed because they were there."], marks: [5, 5, 4, 4] },
];
const cv = () => run("Wren Tolland, head baker", { personas: HIRING, subject: { type: "cv", title: "Wren Tolland, head baker", text: CV.name, files: [], fields: { role: JOB.title, ad: JOB.asks.join("\n") } } }, HELD.map(({ intent, feels, says, marks: [clarity, ease, trust, would_return] }) => ({
  ends: intent === "act_now" ? "satisfied" : intent === "unlikely" ? "confused" : "seen_enough", after: { intent, clarity, ease, trust, would_return },
  steps: says.map((say, i) => step(i, { url: "https://scene.climbos.invalid/", pageTitle: CV.name, screenshot: "cv", act: { ...act(say, MOODS[feels[i]!]), action: i === says.length - 1 ? "leave" : "scroll_down" } })),
})), { headline: "The results get this CV a talk, and one missing line costs it another", understood: HIRING.map((_, n) => id(n)), summary: "Three of six would ask Wren to talk, two of them because of a number. One looked for the hygiene certificate the ad asks for and didn’t find it.", findings: [
  finding(1, "The certificate from the ad isn’t in the CV", { severity: "high", at: [[4, 2]], detail: "The ad asks for a food hygiene certificate, and the CV doesn’t mention one.", recommendation: "If you have one, give it a line of its own, with the year." }),
  finding(2, "The first sentence could be about anybody", { severity: "medium", at: [[2, 0]], detail: "“Hard-working and passionate team player” stands where people look first.", recommendation: "Open with the flour waste you cut from 8% to 3%." }),
  finding(3, "Nobody can tell who ordered the flour", { severity: "medium", at: [[3, 2]], detail: "The ad asks for somebody who orders and watches the costs.", recommendation: "Say what you ordered and for how much a month, if it was your job." }),
] });

// ---- A toast of two minutes

/** What each card in the picture says of its part. */
export const CARDS = ["He built a boat out of a wardrobe", "The kitchen, the band, Aunt Merle…", "Marl, Orrin and the thing with the goat", "Nineteen nights in a hospital chair"] as const;
/** The toast as it would be pasted, with a heading for each part. The engine cuts it into the parts people hear, as it does for a real test. */
const TOAST = [
  ["The boat", "Good evening. I’m Nora, Joss’s sister. When he was nine he built a boat out of a wardrobe. It floated for eleven minutes. I know, because he made me sit in it and count."],
  ["Thank you", "Before I go on I’d like to thank the kitchen, the band, Aunt Merle for the flowers, the Pellows for the tent, Uncle Bram for the car, Tilda and Quill for the cake, the people at the hall, the neighbors who lent us their field, and all of you who drove such a long way through the rain."],
  ["The goat", "Then there was the summer in Tunnwick with Marl and Orrin and the thing with the goat. Orrin, you know what I mean. We still can’t go back to that campsite, and I promised Marl’s mother I would never say why. Ask Orrin when he’s had another glass."],
  ["Ida", "And then he met Ida, who reads the instructions. Last winter Joss was ill, and she slept in a hospital chair for nineteen nights. On the twentieth morning he woke up and asked her whether the boat was still floating. She said yes. So Joss builds the boats, and Ida makes sure they float. Please raise your glass. To Ida and Joss."],
] as const;
export const toast = pieces(TOAST.map(([title, text]) => ({ title, text: `${text}\n\n` })), "videoScript");
const speech = () => work("A toast for Ida and Joss", { type: "speech", fields: { form: "speech", fromName: "Nora", line: "Her brother’s wedding" } }, { v: 1, unit: "words", length: toast.at(-1)!.to, pieces: toast }, [
  { ends: "bored", feels: "db", wants: [5, 1], says: { 1: "A wardrobe! I can see it.", 2: "She’s reading out a list. I’m looking for the bread." }, back: 3 },
  { ends: "seen_enough", feels: "inid", wants: [4, 3, 3, 5], says: { 1: "Eleven minutes. That’s my kind of boy.", 4: "Nineteen nights in a chair. That got me." }, back: 5 },
  { ends: "seen_enough", feels: "ibnd", wants: [4, 2, 2, 5], says: { 3: "I wasn’t there, so I’ll wait.", 4: "Joss builds them and Ida makes them float. I’ll remember that." }, back: 4 },
  { ends: "bored", feels: "ib", wants: [3, 1], says: { 2: "Nine lots of thanks, and I know none of these people." }, back: 2 },
  { ends: "seen_enough", feels: "dnid", wants: [5, 3, 4, 5], says: { 4: "The boat came back. Lovely." }, back: 5 },
  { ends: "confused", feels: "inc", wants: [4, 3, 1], says: { 3: "Who’s Marl? Their whole table is laughing, and I’m not." }, back: 3 },
], { headline: "The boat holds the room, and the list of thanks loses part of it", understood: [0, 1, 2, 3, 4].map(id), summary: "Three of six were still listening when the glasses went up. Two drifted off during the thank-yous, and one at a story that only old friends understand.", findings: [
  finding(1, "Nine thank-yous come before anybody hears about Ida", { severity: "high", at: [[0, 1], [3, 1]], detail: "One name follows another for nearly half a minute, right after the boat.", recommendation: "Thank the hosts in one sentence, and the others at their tables." }),
  finding(2, "The goat is a story for a few friends", { severity: "medium", at: [[5, 2]], detail: "Marl and Orrin aren’t introduced, and what happened isn’t told.", recommendation: "Tell what the goat did, or leave it out." }),
] });

// ---- A message on a phone

export const MESSAGE = "We need to talk about Mom’s house. I’ve spoken to the agent and I think it’s best if I handle it from here. Let me know when you have time.";
const READ: { intent: Interview["intent"]; mood: string; say: string; purpose: string; felt: string; lost: string[]; marks: [clarity: number, ease: number, kind: number, after: number] }[] = [
  { intent: "act_now", mood: "s", say: "“We need to talk.” Nobody writes that when it’s good news.", purpose: "Something has gone wrong with the house", felt: "“We need to talk” made my stomach drop.", lost: ["We need to talk"], marks: [2, 4, 2, 2] },
  { intent: "act_now", mood: "n", say: "Fine. I’ll ring tonight.", purpose: "They want a call about the house", felt: "It’s short, but it’s how we write to each other.", lost: [], marks: [4, 5, 3, 3] },
  { intent: "maybe_later", mood: "f", say: "Handle what? It’s my mother’s house too.", purpose: "It has been decided without me", felt: "“I handle it from here” shuts me out.", lost: ["I handle it from here"], marks: [2, 4, 1, 2] },
  { intent: "act_now", mood: "c", say: "Which agent? Are we selling?", purpose: "Maybe the house is being sold", felt: "I had to guess the most important part.", lost: ["the agent"], marks: [2, 4, 3, 3] },
  { intent: "act_now", mood: "n", say: "She’s offering to do the work, I think.", purpose: "An offer to take care of the house", felt: "I know she means well.", lost: ["I handle it from here"], marks: [3, 4, 4, 3] },
  { intent: "maybe_later", mood: "s", say: "So she’s talked to the agent before she talked to me.", purpose: "They have started to sell and are telling me now", felt: "I’m the last to hear about it.", lost: ["the agent", "I handle it from here"], marks: [3, 4, 2, 2] },
];
const message = () => run("Mom’s house", { subject: { type: "message", title: "We need to talk about Mom’s house", text: MESSAGE, files: [], fields: { form: "phone", fromName: "Edda", to: "My brother and sister" } } }, READ.map(({ intent, mood, say, purpose, felt, lost, marks: [clarity, ease, trust, would_return] }) => ({
  ends: "seen_enough", after: { intent, purpose, trust_reason: felt, confusing_words: lost, clarity, ease, trust, would_return },
  steps: [step(0, { url: "https://scene.climbos.invalid/", screenshot: "message", act: { ...act(say, MOODS[mood]), action: "leave" } })],
})), { headline: "An offer to help reads like a decision already made", understood: [1, 4].map(id), summary: "Three of six stumbled over “I handle it from here”, and two felt shut out by it. Nobody could tell what was said to the agent.", findings: [
  finding(1, "“I handle it from here” sounds as if it’s settled", { severity: "high", at: [[2, 0], [5, 0]], detail: "It was meant as an offer to do the work.", recommendation: "Ask for it: “Shall I do the calls with the agent, if that’s all right with you both?”" }),
  finding(2, "Nobody knows what the agent said", { severity: "medium", at: [[3, 0]], detail: "The message names an agent and doesn’t say what for.", recommendation: "Say in one sentence what you asked and what the answer was." }),
] });

const ALL = { film, song, novel, shelf, prices, battle, cv, speech, message };
export type SampleId = keyof typeof ALL;
const kept = new Map<SampleId, Run>();
/** One of them, made once. */
export const sampleRun = (which: SampleId): Run => { const old = kept.get(which) ?? ALL[which](); kept.set(which, old); return old; };
export const readersOf = (r: Run): string => (r.setup.battle ? "buyers" : kindOf(r.setup).readers);
