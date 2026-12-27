// Finished tests of something watched or heard, made by hand: a short with stills, a song of four minutes and a talk of twenty. Nobody asked Claude, Google or YouTube.
import { mediaMaterial, stepsFor, type Measured, type Moment } from "../src/media.ts";
import { finding, finished, type Way } from "./reading-reports.ts";

const moment = (from: number, to: number, seen: string, said: string, heard: string, energy: Moment["energy"], change = ""): Moment => ({ from, to, seen, said, heard, energy, change });
/** Loudness for each second: soft and loud stretches, as `[until, level]`. */
const loud = (...parts: [until: number, level: number][]): number[] => parts.flatMap(([until, level], i) => Array.from({ length: until - (parts[i - 1]?.[0] ?? 0) }, (_, n) => Math.round(Math.max(0, Math.min(1, level + Math.sin(n * 1.7) * 0.05)) * 100) / 100));
const way = (who: number, ends: Way["ends"], feels: string, wants: number[], after: Way["after"], says: Way["says"] = {}, picked?: boolean): Way => ({ who, ends, feels, wants, after, says, ...(picked === undefined ? {} : { picked }) });

// ---- A short: 42 seconds, upright, half of the viewers without sound

const COOK: Moment[] = [
  moment(0, 3, "Five empty pans on a stove, seen from above. The caption reads “5 dinners, 1 hour”.", "Five dinners. One hour. Watch.", "A clock ticks, then a drum.", 4, "It starts at once"),
  moment(3, 8, "Hands tip chopped onions into all five pans.", "Everything starts with the same onions.", "Sizzling and a light beat.", 4),
  moment(8, 18, "Three pans get rice, lentils and tomatoes. The captions stop.", "Rice in this one, lentils in that one, and tomatoes for the pasta.", "The beat goes on.", 3),
  moment(18, 28, "A cook talks to the camera in a white kitchen.", "I learned this from my aunt, who cooked for nine people every day, and she always used to say that a pan is never full.", "The music drops away.", 2, "The cooking stops and somebody talks"),
  moment(28, 38, "Five plates are filled one after another.", "Two for tonight, three for the freezer.", "The beat comes back.", 4, "Back to the food"),
  moment(38, 42, "Five boxes in a freezer. The caption reads “Recipe below”.", "The list is below.", "A last drum.", 3),
];
export const shortSound: Measured = { loudness: loud([3, 0.8], [18, 0.68], [28, 0.42], [42, 0.74]), quiet: [], bpm: 104 };
export const short = () => finished("short", {
  title: "Five dinners in one hour", type: "video", fields: { form: "short", seconds: "42" }, parts: [],
  material: mediaMaterial(COOK, { seconds: 42, measured: shortSound, stills: [0, 3, 8, 13, 18, 28, 33, 38].map((at, n) => ({ at, name: `still-${n + 1}.jpg` })) }),
  site: { name: "Five dinners in one hour", purpose: "Shows how to cook five dinners at once from one base.", audience: "People who cook for a family after work.", features: [{ name: "One base for five dinners", primary: true }, { name: "Three go in the freezer", primary: false }] },
  ways: [
    way(0, "seen_enough", "iiinid", [4, 4, 4, 3, 4, 5], { purpose: "You make five dinners from the same onions.", best: "The five pans at 0:00", worst: "The aunt story at 0:18", would_return: 4, intent: "act_now" }, { 1: ["Five pans at once? All right, show me.", "The five pans from above"] }),
    way(3, "bored", "iinb", [4, 4, 3, 1], { purpose: "Cooking a lot of food in one go.", best: "The onions going into all five pans", worst: "0:18, when the talking starts", would_return: 3, intent: "unlikely", ease: 3 }, { 4: ["Why is there a story now? I came for the pans.", "", "The cooking stops for ten seconds of talking"] }),
    way(5, "bored", "iicb", [4, 4, 3, 1], { purpose: "Something about five pans, I had no sound.", best: "The first picture", worst: "A man talking, and no captions", would_return: 2, intent: "no", clarity: 3, ease: 2 }, { 3: ["What goes in which pan? There is nothing to read any more.", "", "The captions stop after 0:08"], 4: ["He is talking and I can’t hear him. Next.", "", "Without sound there is nothing to follow from 0:18"] }),
    way(8, "seen_enough", "idiiid", [4, 5, 4, 4, 4, 5], { purpose: "One base, five meals, three of them for later.", best: "Three for the freezer at 0:28", worst: "Nothing stood out", would_return: 5, intent: "act_now" }, { 5: ["Three for the freezer. That is my whole week.", "The freezer boxes"] }),
    way(11, "not_for_me", "n", [2], { purpose: "A cooking video.", best: "Nothing stood out", worst: "The first second, I don’t cook", would_return: 1, intent: "no" }, { 1: ["Cooking. Not my thing.", "", ""] }),
    way(12, "bored", "inb", [4, 3, 1], { purpose: "Cooking fast, I think.", best: "The five pans", worst: "0:08, too many things at once", would_return: 2, intent: "unlikely", ease: 3 }, { 3: ["Three pans at once and I’ve lost which is which.", "", "Three dishes in ten seconds"] }),
    way(13, "seen_enough", "iiinii", [4, 4, 4, 3, 4, 4], { purpose: "How to cook for the week in an hour.", best: "The plates at 0:28", worst: "The story in the middle", would_return: 4, intent: "maybe_later" }),
    way(9, "bored", "innb", [3, 3, 3, 1], { purpose: "Meal prep with one base.", best: "The beat and the pans", worst: "The white kitchen", would_return: 2, intent: "unlikely", ease: 3 }, { 4: ["And we stop to talk about an aunt. Bye.", "", "The story in the middle"] }),
  ],
  analysis: {
    headline: "Five pans stop the thumb, and a story at 0:18 loses half of those who stayed.", summary: "Seven of eight viewers stayed past the first three seconds, because five pans at once are easy to want. Three swiped on when the cooking stopped for a story about an aunt, and one of them had no sound and nothing to read. Keep the pans in the picture while the story is told, and caption all of it.",
    understood: ["V01", "V02", "V04", "V07", "V08"], features: [{ name: "One base for five dinners", primary: true, visitors: ["V01", "V04", "V07", "V08"] }, { name: "Three go in the freezer", primary: false, visitors: ["V04"] }],
    findings: [
      finding("F1", "The cooking stops for a story at 0:18", { severity: "high", visitors: ["V02", "V03", "V08"], evidence: [{ visitor: "V02", step: 3 }, { visitor: "V08", step: 3 }, { visitor: "V03", step: 3 }], detail: "Ten seconds of talking in a white kitchen stand between the pans and the plates. Three viewers swiped on there.", recommendation: "Tell the story over the pans, in one sentence." }),
      finding("F2", "Without sound there is nothing to follow after 0:08", { area: "clarity", severity: "high", visitors: ["V03"], evidence: [{ visitor: "V03", step: 2 }], detail: "The captions stop once the dishes split up, so somebody without sound can’t tell which pan is which.", recommendation: "Caption every line, and name each dish over its pan." }),
      finding("F3", "Three dishes begin in ten seconds", { severity: "medium", visitors: ["V06"], evidence: [{ visitor: "V06", step: 2 }], detail: "Rice, lentils and tomatoes go in one after another, and one viewer lost track.", recommendation: "Give each pan a second of its own." }),
    ],
    strengths: [{ title: "Five pans from above", detail: "Viewers knew within a second what they would get.", visitors: ["V01", "V04", "V08"] }], groupNotes: [], earlier: [], checkWithPeople: ["Do people who save it cook from it?"],
  },
});

// ---- A song of four minutes, in 24 parts

const LINES = ["The kitchen light is on again", "I count the cars from ten", "You said you’d call at nine", "I know that song by heart"], TUNE = stepsFor(240, []);
const sung = (n: number) => (n < 3 || (n > 13 && n < 17) ? "" : `${LINES[n % 4]} / ${LINES[(n + 1) % 4]}`);
export const songSound: Measured = { loudness: loud([30, 0.4], [80, 0.62], [130, 0.8], [168, 0.36], [240, 0.84]), quiet: [[166, 168.5]], bpm: 92 };
export const song = () => finished("song", {
  title: "Kitchen Light", type: "song", fields: { form: "vocals", artist: "Ana Reyes", genre: "A quiet evening", seconds: "240" }, parts: [],
  material: mediaMaterial(TUNE.map(([from, to], n) => moment(from, to, "", sung(n), n < 3 ? "A soft electric piano plays the same four chords." : n < 14 ? "A low voice, drums and a round bass." : n < 17 ? "Only the piano, very slow." : "The whole band, and a second voice.", n < 3 ? 2 : n < 14 ? 3 : n < 17 ? 1 : 5, n === 3 ? "The singing starts" : n === 14 ? "The band drops out" : n === 17 ? "Everything comes back" : "")), { seconds: 240, measured: songSound, stills: [] }),
  site: { name: "Kitchen Light", purpose: "A slow song about waiting for a call.", audience: "People who play music while they cook or read.", features: [{ name: "The chorus with two voices", primary: true }, { name: "The piano at the start", primary: false }] },
  ways: [
    way(2, "seen_enough", "nniiiiiiiiiiiinnnidddiii", [3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 3, 3, 3, 4, 5, 5, 5, 4, 4, 4], { purpose: "Somebody waits for a call that doesn’t come.", best: "When everything comes back at 2:50", worst: "The slow part at 2:20", would_return: 4, intent: "act_now" }, { 18: ["There it is. I turned it up.", "The second voice"] }, true),
    way(6, "bored", "nb", [3, 1], { purpose: "A slow piano song.", best: "Nothing stood out", worst: "0:05, still only piano", would_return: 2, intent: "unlikely" }, { 2: ["Four chords, round and round. Skip.", "", "Nothing but the piano for the first half minute"] }, false),
    way(4, "bored", "nnb", [3, 3, 1], { purpose: "Something calm.", best: "The piano, at first", worst: "It doesn’t start", would_return: 2, intent: "unlikely" }, { 3: ["When does it begin?", "", "The singing hasn’t started at 0:15"] }, false),
    way(9, "seen_enough", "iiiiiiiiiiiiiiniiddddddd", [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 3, 4, 4, 5, 5, 5, 5, 5, 5, 5], { purpose: "A phone that stays quiet.", best: "The second voice", worst: "Nothing stood out", would_return: 5, intent: "act_now" }, { 4: ["That voice. I stopped what I was doing.", "The low voice"] }, true),
    way(12, "bored", "nniiiiiiiiiiiib", [3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 3, 3, 3, 1], { purpose: "Waiting for a call.", best: "The bass when the singing starts", worst: "2:20, it nearly stops", would_return: 3, intent: "maybe_later", ease: 3 }, { 15: ["Did it end? Right, next one.", "", "The band drops out at 2:20 and it sounds over"] }, true),
    way(20, "bored", "nniiiiiiiiiinnbb", [3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 3, 3, 2, 1], { purpose: "Someone who can’t sleep.", best: "The chorus", worst: "The long quiet part", would_return: 3, intent: "maybe_later", ease: 3 }, { 5: ["Is this the chorus already?", "", "The first line comes back at once"], 16: ["I’d drifted off by now.", "", "Half a minute of slow piano in the middle"] }, false),
    way(22, "not_for_me", "n", [2], { purpose: "A slow song.", best: "Nothing stood out", worst: "I like it louder", would_return: 1, intent: "no" }, { 1: ["Too quiet for me.", "", ""] }, false),
    way(27, "seen_enough", "nniiiiiiiiiiiiinniiddiii", [3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 3, 3, 4, 4, 5, 5, 4, 4, 4], { purpose: "Missing somebody at home.", best: "The end, with both voices", worst: "The first half minute", would_return: 4, intent: "act_now" }, {}, true),
  ],
  analysis: {
    headline: "Listeners who hear the voice stay, and two of eight never get to it.", summary: "The singing starts after half a minute of the same four chords, and two listeners had skipped by then. Two more left in the slow part at 2:20, where one thought the song was over. Bring the voice in earlier, and keep the bass under the slow part.",
    understood: ["V01", "V04", "V05", "V08"], features: [{ name: "The chorus with two voices", primary: true, visitors: ["V01", "V04", "V08"] }, { name: "The piano at the start", primary: false, visitors: ["V03"] }],
    findings: [
      finding("F1", "Half a minute of piano before the voice", { severity: "high", visitors: ["V02", "V03"], evidence: [{ visitor: "V02", step: 2 }, { visitor: "V03", step: 3 }], detail: "The same four chords go round until 0:30. Two listeners skipped before anybody sang.", recommendation: "Let the voice come in after the first four chords." }),
      finding("F2", "The slow part at 2:20 sounds like the end", { severity: "medium", visitors: ["V05", "V06"], evidence: [{ visitor: "V05", step: 15 }, { visitor: "V06", step: 16 }], detail: "The band drops out for half a minute. One listener thought it was over, and another drifted off.", recommendation: "Keep the bass going, or make it half as long." }),
      finding("F3", "The words of the first verse come back too soon", { severity: "low", visitors: ["V06"], evidence: [{ visitor: "V06", step: 5, quote: "The kitchen light is on again" }], detail: "The first line is back after ten seconds, and one listener heard it as the chorus.", recommendation: "Keep that line for the chorus." }),
    ],
    strengths: [{ title: "The low voice at 0:30", detail: "It made people stop what they were doing.", visitors: ["V04", "V05"] }], groupNotes: [], earlier: [], checkWithPeople: ["Do people save it after the first chorus?"],
  },
});
