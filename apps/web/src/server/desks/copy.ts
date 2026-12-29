// Copy desk on the web server: works on a text somebody pasted or on the words of one web page, with the project's business brief when it has one.
import "server-only";
import { z } from "zod";
import { COPY_FORMS, COPY_OUTPUT, COPY_PAGE, copyChoices, copyFirst, copyForm, copyHtml, copyMaterial, copyTold, estimateWork, hostOf, improveCopy, isPrivate, MOST_COPY, MOST_GOAL, MOST_TONE, subjectOf, webAddress, type CopyAsk, type CopyBody, type CopyForm, type CopyMaterial, type SitePage } from "@climbos/engine";
import { CloudError } from "../cloud";
import { readBy } from "../look";
import { desk, type Given, type Made } from "./desk";

const FORMS = COPY_FORMS.map((f) => f.id) as [CopyForm, ...CopyForm[]], LETTERS = MOST_COPY.toLocaleString("en-US");
const bad = (message: string): never => { throw new CloudError("invalid", message); };
const line = (given: Given, name: "goal" | "tone", most: number) => { const t = typeof given[name] === "string" ? given[name].toWellFormed().trim() : ""; return t.length > most ? bad(`${name}: keep it to ${most} characters.`) : t; };
/** "shop.example/jackets": what a page is called until somebody renames it. */
const pageName = (url: string) => `${hostOf(url).replace(/^www\./, "")}${new URL(url).pathname.replace(/\/$/, "")}`;
const work = (m: Made<CopyAsk, CopyMaterial, CopyBody>) => ({ title: m.title, ask: m.ask, material: m.material, body: m.body, choices: copyChoices(m.choices, m.body), date: m.date });

export const copy = desk<CopyAsk, CopyMaterial, CopyBody>({
  read(given) {
    const typed = typeof given.url === "string" ? given.url.trim() : "", { text, cut } = copyMaterial(typeof given.text === "string" ? given.text : "");
    if (typed && text) bad("Send a web address or a text, not both.");
    if (!typed && !text) bad("Paste the text to work on, or send a web address.");
    if (cut) bad(`Keep the text to ${LETTERS} characters.`);
    const goal = line(given, "goal", MOST_GOAL) || bad("goal: say what the text should achieve."), tone = line(given, "tone", MOST_TONE), said = { goal, ...(tone ? { tone } : {}) };
    if (typed) {
      const url = webAddress(typed.slice(0, 2000)) ?? bad("That isn’t a web address.");
      if (isPrivate(url)) bad("That address is only reachable from your own computer or network. climbOS can only read pages that are open to the internet.");
      return { ask: { form: "page", url, ...said }, title: pageName(url), host: hostOf(url).replace(/^www\./, "") };
    }
    const form = z.enum(FORMS).safeParse(given.form ?? "other").data ?? bad(`form: use ${FORMS.join(", ")}.`);
    return { ask: { form, ...said }, title: ((form === "email" && subjectOf(text)?.words) || text.split("\n", 1)[0]!).replace(/\s+/g, " "), material: { text } };
  },
  label: (ask) => `Worked on ${ask.url ? pageName(ask.url).slice(0, 80) : copyForm(ask.form).one}`,
  letters: (ask, m) => m?.text.length ?? (ask.url ? COPY_PAGE : 0),
  // The aim, the tone and a brief are read with it.
  cost: (use, letters) => ({ dollars: estimateWork(use.report, { letters: Math.min(letters, MOST_COPY) + 1500, output: COPY_OUTPUT }), requests: 1 }),
  /** Only the words of that one page. */
  async gather(ask, signal, team) {
    const { pages } = await readBy<{ pages: SitePage[] }>({ url: ask.url!, pages: 1, team }, "The page couldn’t be read. Try again in a minute.", signal), page = pages[0], got = copyMaterial(page?.text ?? "");
    return got.text ? { ...got, url: page!.url } : bad("The page has no words that can be read.");
  },
  run: ({ brain, use, ask, material, signal }) => improveCopy(brain, use.report, ask, material, signal),
  first: (body) => copyFirst(body).do_first,
  html: (m, o) => copyHtml(work(m), o),
  told: (m) => copyTold(work(m)),
  brief: true,
  says: "copy improves a text or the words of one public web page: it gives changes to take or leave, each with the words now, the new words and why, and up to five first lines or subject lines. Send exactly one of text and url, and always goal. The words now stand in the text once, so they can be replaced as they are. Figures, prices, names and links in new words come from the text or the business brief. It leaves a good text as it is, and it never says how many people will answer or buy",
  fields: {
    text: z.string().max(MOST_COPY).optional().describe(`For copy: the text to improve, up to ${LETTERS} characters, an email with its subject line first`), url: z.string().max(2000).optional().describe("For copy: one public page to improve, such as example.com/pricing"),
    form: z.enum(FORMS).optional().describe("For copy: what the text is. other is the default, and a url is always a page"), goal: z.string().max(MOST_GOAL).optional().describe("For copy: what the text should achieve, such as: get people to book a call"), tone: z.string().max(MOST_TONE).optional().describe("For copy: the tone it should have, such as: warm and plain. Left out, it keeps its own"),
  },
});
