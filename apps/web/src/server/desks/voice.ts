// Customer voice on the web server: reads a pile of customers' words, and never the business brief, so that it hears only them.
import "server-only";
import { z } from "zod";
import { cleanVoices, estimateWork, fitting, hearVoices, MOST_VOICE, MOST_VOICES, plural, readVoices, VOICE_OUTPUT, VOICE_SOURCES, voiceHtml, voiceTold, type VoiceAsk, type VoiceBody, type VoiceSource } from "@climbos/engine";
import { CloudError } from "../cloud";
import { desk, type Made } from "./desk";

type Voices = { voices: string[] };
const SOURCES = VOICE_SOURCES.map((s) => s.id) as [VoiceSource, ...VoiceSource[]];
const bad = (message: string): never => { throw new CloudError("invalid", message); };
/** "42 reviews": what it is called until somebody renames it. */
const pile = (ask: VoiceAsk, n: number) => plural(n, VOICE_SOURCES.find((s) => s.id === ask.source)!.one);
const work = (m: Made<VoiceAsk, Voices, VoiceBody>) => ({ title: m.title, ask: m.ask, voices: m.material.voices, body: m.body, date: m.date });

export const voice = desk<VoiceAsk, Voices, VoiceBody>({
  /** The form sends `voices`, split and cleaned already, as the person saw them. A program sends `text`. Both are cleaned here, whoever says that they are. */
  read(given) {
    const source = z.enum(SOURCES).safeParse(given.source ?? "mixed").data ?? bad(`source: use ${SOURCES.join(", ")}.`), many = z.array(z.string()).max(MOST_VOICES).safeParse(given.voices);
    const all = many.success ? many.data.map((v) => v.toWellFormed()) : null, text = typeof given.text === "string" ? given.text.toWellFormed() : "";
    const got = all ? { ...cleanVoices(all), left: all.length - fitting(all) } : readVoices(text);
    if (got.left) bad(`Keep it to ${MOST_VOICE.toLocaleString("en-US")} characters and ${MOST_VOICES.toLocaleString("en-US")} voices.`);
    if (!got.voices.length) bad("Paste what customers wrote.");
    return { ask: { source }, title: pile({ source }, got.voices.length), material: { voices: got.voices } };
  },
  label: (ask, m) => `Read ${pile(ask, m.voices.length)}`,
  letters: (_, m) => (m ? m.voices.reduce((n, v) => n + v.length, 0) : 0),
  cost: (use, letters) => ({ dollars: estimateWork(use.report, { letters: Math.min(letters, MOST_VOICE), output: VOICE_OUTPUT }), requests: 1 }),
  run: ({ brain, use, ask, material, signal }) => hearVoices(brain, use.report, ask, material.voices, signal),
  first: (body) => body.do_first,
  html: (m, o) => voiceHtml(work(m), o),
  told: (m) => voiceTold(work(m)),
  says: "voice reads what customers wrote (reviews, survey answers, support messages, call notes) and says what they love, struggle with, wish for and doubt, why they buy, which words they use, and what is safe to claim, each with quotes. Send it as text, one voice after another with an empty line between them. Email addresses, numbers, links, names where they usually stand and the columns that say who wrote are taken out before anything is kept, but names inside sentences aren't found, so take those out first. It hears only these people, so its counts are never shares of all customers",
  fields: { text: z.string().max(2 * MOST_VOICE).optional().describe("For voice: what customers wrote, up to 60,000 characters, with an empty line between one person and the next, or as the rows of a CSV"), source: z.enum(SOURCES).optional().describe("For voice: where the words come from. mixed is the default") },
});
