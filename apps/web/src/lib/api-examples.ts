// One request and one answer for each type of test that is met part by part, for the documentation. Everything in them is made up.
// server/api-start.test.ts starts each request, and server/api-parts.test.ts holds each answer to what the API really says, so neither can go stale.
import type { stopsSummary, SubjectType } from "@climbos/engine";

/** `answer` is what stands in `result` for this type, beside the findings that every test has. */
export type ApiExample = { name: string; ask: { subject: object; [field: string]: unknown }; answer: object };

const SIMULATED = "Simulated people don’t predict what real people pay.";
/** An answer about something people can stop reading, watching or hearing. */
const stayed = (people: number, end: number, ...parts: [title: string, here: number, stopped: [visitor: string, why: string, said: string][], want: number, mood: number][]) => ({
  who_stayed: { people, got_to_the_end: end, parts: parts.map(([title, still_there, stopped, want_to_go_on, mood], n) => ({ number: n + 1, title, still_there, stopped: stopped.map(([visitor, why, said]) => ({ visitor, why, said })), want_to_go_on, mood })) },
});
export const API_EXAMPLES: Partial<Record<SubjectType, ApiExample>> = {
  story: {
    name: "Novel or story",
    ask: { project: "Salt Road", visitors: 10, subject: { type: "story", title: "Salt Road", text: "Chapter 1\n\nThe lorry left the yard before anyone was awake.\n\nChapter 2\n\nThe border was a hut and a lamp.", fields: { form: "novel", line: "Two sisters, one lorry.", genre: "Crime" } } },
    answer: stayed(10, 8, ["Chapter 1", 10, [["V02", "Bored", "I still don’t know whose lorry it is."]], 3.8, 3.9], ["Chapter 2", 9, [["V04", "Not for them", "Too much salt for me."]], 3.4, 3.6]),
  },
  script: {
    name: "Film, TV or stage script",
    ask: { project: "Night Ferry", subject: { type: "script", title: "Night Ferry", text: "INT. FERRY - NIGHT\n\nMARTA counts the lifejackets.\n\nMARTA\nOne short.\n\nEXT. DECK - NIGHT\n\nRain. IDA holds the rail.\n\nIDA\nThen I swim.", fields: { form: "film" } } },
    answer: stayed(10, 9, ["INT. FERRY - NIGHT", 10, [["V06", "Bored", "Two people counting. Next."]], 4.1, 3.8]),
  },
  videoScript: {
    name: "Video script",
    ask: { project: "Kitchen channel", subject: { type: "videoScript", title: "Five dinners in one hour", text: "Five dinners. One hour. Watch.\n\nEverything starts with the same onions. While they cook, I’ll show you how to pack all five.", fields: { form: "video" } } },
    answer: stayed(10, 9, ["Opening", 10, [["V03", "Not for them", "I don’t cook, so I’m gone."]], 4, 3.7]),
  },
  article: {
    name: "Article, essay or post",
    ask: { url: "example.com", subject: { type: "article", title: "How long does bread keep?", text: "Most bread keeps for three days at room temperature.\n\nIn a freezer it keeps for three months, if you slice it first.", fields: { form: "article" } } },
    answer: stayed(10, 9, ["How long does bread keep?", 10, [["V08", "Lost trust", "Who says three months?"]], 3.5, 3.4]),
  },
  speech: {
    name: "Speech or toast",
    ask: { project: "Toast for Tom", subject: { type: "speech", title: "Toast for Tom", text: "I have known Tom for ten years, and he was late for all of them.\n\nToday he was early.", fields: { line: "A wedding, after dinner", fromName: "Ann", to: "Both families and old friends" } } },
    answer: stayed(10, 9, ["Opening", 10, [["V06", "Bored", "Another speech about being late."]], 3.9, 4]),
  },
  video: {
    name: "Video",
    ask: { project: "Kitchen channel", subject: { type: "video", link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", fields: { form: "youtube", seconds: "212" } } },
    answer: stayed(10, 9, ["0:00 to 0:05", 10, [["V05", "Not for them", "Cooking. Not my thing."]], 4.2, 4]),
  },
  song: {
    name: "Song or instrumental",
    ask: { project: "Kitchen Light", subject: { type: "song", work: "3e0b7c52-8a41-4f0e-9c1d-5b7f2a6d1e90" } },
    answer: stayed(10, 8, ["0:00 to 0:05", 10, [["V07", "Bored", "It takes its time, and I don’t."], ["V09", "Not for them", "Too soft for the gym."]], 3.6, 3.7]),
  },
  spoken: {
    name: "Podcast episode or audiobook chapter",
    ask: { project: "Harbour Talk", subject: { type: "spoken", work: "71c2d9ab-0f3e-4b65-a7d8-2e9f4c1b8a03" } },
    answer: stayed(10, 9, ["0:00 to 0:05", 10, [["V02", "Bored", "They are still saying hello."]], 3.3, 3.2]),
  },
  audioAd: {
    name: "Jingle, voice-over or audio ad",
    ask: { url: "example.com", subject: { type: "audioAd", work: "c5a90e14-6d27-4c3b-8f52-9b0e7d4a6c18" } },
    answer: stayed(10, 9, ["0:00 to 0:03", 10, [["V01", "Frustrated", "Louder than the song before it."]], 2.9, 2.8]),
  },
  look: {
    name: "Quick look: a name, slogan, logo, poster or first screen",
    ask: { project: "New spray", subject: { type: "look", text: "Brisa", fields: { form: "name", what: "A cleaning spray without perfume" } } },
    answer: {
      numbers: [{ what: "Told rightly what it is", people: 3, of: 10 }],
      glance: { of: 10, told_rightly_what_it_is: ["V01", "V02", "V03"], kept_the_name: { people: ["V01", "V02", "V04"], others_said: ["Breeze"] }, words: [{ word: "fresh", people: ["V01", "V06"] }], meanings_to_check: [{ language: "Portuguese", meaning: "Being hung over, in some places", visitor: "V07" }], how_they_say_it: [{ as: "BREE-za", people: ["V01", "V03"] }], reminds_them_of: [{ visitor: "V01", said: "the sea" }] },
    },
  },
  idea: {
    name: "Business idea or price list",
    ask: { project: "Warm lunch box", subject: { type: "idea", title: "Warm lunch box", text: "A box that keeps a child’s lunch warm until noon. We fill it, bring it to school and wash it.", fields: { form: "idea", about: "what your children eat at school", currency: "USD", per: "month" } } },
    answer: {
      numbers: [{ what: "Would change to it", people: 4, of: 10 }],
      idea: { have_this_trouble: { never: ["V03"], sometimes: ["V01", "V05"], often: ["V02"] }, use_now: [{ visitor: "V01", said: "Sandwiches from home" }], would_change_to_it: { yes: ["V02"], maybe: ["V01"], no: ["V03"] }, worries: [{ visitor: "V01", said: "Who washes it?" }], missing: [{ visitor: "V05", said: "What it does with allergies" }] },
      prices: {
        note: SIMULATED,
        ranges: [{ currency: "USD", for: "month", answers: 9, of: 10, too_cheap_to_trust: { low: 10, middle: 15, high: 20 }, good_value: { low: 30, middle: 39, high: 45 }, getting_expensive: { low: 55, middle: 60, high: 75 }, too_expensive: { low: 80, middle: 99, high: 120 }, would_never_pay: 1 }],
        too_few_for_a_range: [], in_their_words: [{ visitor: "V02", said: "Less than the school’s own lunch" }],
      },
    },
  },
  shelf: {
    name: "Shop shelf, marketplace listing or local business",
    ask: { project: "Oat drink", subject: { type: "shelf", title: "Norrland", text: "Oats, water, a little salt.", fields: { form: "packaging", what: "oat drink", price: "£2.49", rivals: "[{\"name\":\"Dale Oats\",\"price\":\"£2.80\"}]" } } },
    answer: {
      numbers: [{ what: "Saw it first", people: 6, of: 10 }],
      shelf: {
        of: 10, things: [{ name: "Norrland", yours: true, saw_it_first: ["V01", "V02"], picked_it_up: ["V01"], chose_it: ["V01"] }, { name: "Rival A", yours: false, saw_it_first: ["V03"], picked_it_up: ["V03"], chose_it: ["V03"] }], chose_nothing: ["V04"],
        for_yours: [{ visitor: "V01", said: "Only three things in it" }], against_yours: [{ visitor: "V03", said: "I can’t tell whether it foams" }], why_another: [{ visitor: "V03", took: "Rival A", said: "It says organic" }], why_nothing: [{ visitor: "V04", said: "None of them says how much is in it" }], could_not_find_out: [{ visitor: "V04", said: "The size" }],
      },
    },
  },
};
/** What `result` holds of a website test besides its findings: why people wouldn't go on, and what they expected and didn't find. */
export const STOPS_EXAMPLE = {
  what_stops_people: { from: "buying", visitors_counted: 9, site_not_for_them: 1, nothing_against_it: 2, reasons: [{ reason: "Delivery costs show up only at the end", visitors: 4, said: [{ visitor: "Maya Thompson", words: "I only saw the delivery price after I typed everything in", page: "Checkout" }] }] },
  promises: { visitors_counted: 9, kept: 6, partly: 1, broken: 1, never_checked: 1, not_as_expected: [{ visitor: "Maya Thompson", expected: "Bread at my door tomorrow", found: "Only in two days", page: "Delivery", kept: "no" }] },
} satisfies NonNullable<ReturnType<typeof stopsSummary>>;
/** JSON the way a person would write it: what is short stays on one line. */
export function shown(value: unknown, room = 92, indent = ""): string {
  const flat = JSON.stringify(value, null, 1).replace(/\n\s*/g, " ");
  if (typeof value !== "object" || value === null || flat.length + indent.length <= room) return flat;
  const deeper = `${indent}  `, rows = Array.isArray(value) ? value.map((v) => shown(v, room, deeper)) : Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${shown(v, room, deeper)}`), [open, close] = Array.isArray(value) ? "[]" : "{}";
  return `${open}\n${rows.map((r) => deeper + r).join(",\n")}\n${indent}${close}`;
}
