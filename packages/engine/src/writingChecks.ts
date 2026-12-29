// The free checks of a story, a script, a video script or an article. They count words and look for a few things a writer misses in their own text. Anyone can add any text, so no pattern here may look further than a short way ahead or back. They warn at most, and never lower a grade.
import { visible, cutWords } from "./post.ts";
import { plural } from "./figures.ts";
import type { Piece } from "./material.ts";
import type { Check, CheckArea, Subject } from "./types.ts";

const check = (id: string, area: CheckArea, title: string, result: Exclude<Check["result"], "fail">, detail: string, examples: string[] = []): Check => ({ id, area, title, result, detail, examples: examples.slice(0, 5), weight: 0 });
const count = (n: number) => n.toLocaleString("en-US");

/** What each form is held to: how many words a minute it goes by, the longest sentence that still reads well, the school grade above which its text is hard for its readers, and its usual length. Scripts have no grade, because names and scene headings would only blur it. */
type Bar = { pace: number; said?: true; longest: number; grade?: number; least?: [number, string]; most?: [number, string]; talk?: "quotes" | "names"; prose?: true };
const READ = 230, SAY = 150, PAGE = 180;
const TALE: Bar = { pace: READ, longest: 50, grade: 12, talk: "quotes", prose: true }, SCRIPT: Bar = { pace: PAGE, longest: 40, talk: "names" }, SPOKEN: Bar = { pace: SAY, said: true, longest: 30, grade: 9 }, TEXT: Bar = { pace: READ, longest: 50, grade: 13, prose: true };
const BARS: Record<string, Bar> = {
  novel: { ...TALE, least: [40_000, "Most novels have 60,000 to 110,000, so this is fine for a first part and short for a whole one."], most: [130_000, "Most novels have 60,000 to 110,000."] },
  shortStory: { ...TALE, most: [20_000, "Most short stories have fewer than 10,000."] },
  children: { ...TALE, pace: SAY, said: true, longest: 25, grade: 5 },
  film: SCRIPT, tv: SCRIPT, stage: { ...SCRIPT, pace: SAY },
  video: SPOKEN, podcast: SPOKEN, speech: { ...SPOKEN, longest: 25 }, ad: { ...SPOKEN, most: [150, "Most ads last 15 to 60 seconds."] },
  article: TEXT, essay: TEXT, post: { ...TEXT, grade: 10, longest: 40 },
};
const FIRST: Partial<Record<Subject["type"], string>> = { story: "novel", script: "film", videoScript: "video", article: "article", speech: "speech" };

const segments = new Intl.Segmenter("en", { granularity: "word" }), sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const wordsIn = (t: string): string[] => { const out: string[] = []; if (/[\p{L}\p{N}]/u.test(t)) for (const s of segments.segment(t)) if (s.isWordLike) out.push(s.segment); return out; };
/** The text with one line for each paragraph. Some files break their lines at a fixed width, which would cut every sentence and every quote. */
function unwrapped(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trim());
  return lines.map((line, i) => { const before = lines[i - 1] ?? ""; return i === 0 ? line : `${before.length >= 40 && line && !/[.!?…:"”’»*。！？।؟]$/.test(before) && !/^(?:[-–—*•#]|\d{1,4}[.)])/.test(line) ? " " : "\n"}${line}`; }).join("");
}
/** A title before a name doesn't end a sentence. */
const TITLE = /(?<!\p{L})(?:Mr|Mrs|Ms|Dr|St|Prof|Mx|vs|No)\. ?$/u;
type Sentence = { text: string; words: string[]; /** The part it is in, or "" when the parts aren't known. */ part: string };
function sentencesOf(text: string, part: string): Sentence[] {
  const out: Sentence[] = [];
  for (const line of text.split("\n")) {
    if (!/[\p{L}\p{N}]/u.test(line)) continue;
    let held: string[] = [];
    const put = () => { const text = held.join(""), words = wordsIn(text); if (words.length) out.push({ text: text.trim(), words, part }); held = []; };
    for (const { segment } of sentences.segment(line)) { held.push(segment); if (!TITLE.test(segment.slice(-8))) put(); }
    put();
  }
  return out;
}

const COMMON = new Set("the and of to was that with you he she it for".split(" "));
/** Whether a text is English: about a fifth of any English text is made of these few words. */
const isEnglish = (words: string[]) => { const some = words.slice(0, 3000).map((w) => w.toLowerCase()); return some.includes("the") && some.filter((w) => COMMON.has(w)).length >= some.length * 0.08; };
const syllables = (word: string) => { const w = word.toLowerCase().replace(/[^a-z]/g, ""); return w.length <= 3 ? 1 : (w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "").match(/[aeiouy]{1,2}/g)?.length ?? 1); };

/** Words between quotes, whichever kind the writer uses: “”, "", «», „“, 「」, ‘’ or a dash at the start of a line. Single quotes count only around words that end in a mark, since an apostrophe looks the same. */
function quotedWords(text: string): number {
  const said = (re: RegExp) => [...text.matchAll(re)].reduce((n, m) => n + wordsIn(m[0]).length, 0);
  return Math.max(said(/“[^“”\n]*(?:”|$)|„[^“”\n]*(?:[“”]|$)|«[^«»\n]*(?:»|$)|[「『][^」』\n]*(?:[」』]|$)|"[^"\n]*(?:"|$)/gm), said(/(?<![\p{L}\p{N}])[‘'](?=[\p{Lu}\p{N}…—])[^\n‘]{0,1000}?[.,!?…—-][’'](?!\p{L})/gu), said(/^[—–][^\n]*$/gm));
}
/** A name over the lines someone speaks, as film scripts have it, or before them with a colon, as many plays do. */
const NAME = /^(?!(?:INT|EXT|EST|I\/E)[./ ]|(?:ACT|SCENE|FADE|CUT|THE END)(?!\p{L}))[\p{Lu}\p{N}][\p{Lu}\p{N} .'’#&/-]{0,38}(?: ?\([^()]{0,60}\))?\^?$/u, NAMED = /^[\p{Lu}][\p{Lu}\p{N} .'’&-]{0,30}(?: ?\([^()]{0,60}\))?: +(\S.*)$/u;
function linesSpoken(text: string): number {
  let n = 0, on = false, empty = true;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim(), named = NAMED.exec(line);
    if (!line) { on = false; empty = true; continue; }
    if (named) { n += wordsIn(named[1]!).length; on = false; }
    else if (on) n += /^\([^)]*\)$/.test(line) ? 0 : wordsIn(line).length;
    else if (empty && /\p{Lu}{2}/u.test(line) && NAME.test(line)) on = true;
    empty = false;
  }
  return n;
}

const LETTER = "(?<![\\p{L}\\p{N}])", END = "(?![\\p{L}\\p{N}])";
/** What writers leave for later. TK Maxx is a shop. */
const LATER = [`${LETTER}(?:TK)+${END}(?! Maxx)`, `${LETTER}(?:TODO|TBD|TBC|FIXME|X{4,})${END}`, "[Ll]orem ipsum", "\\{\\{[^{}\\n]{1,60}\\}\\}", "(?<=[\\p{L},:] ?)_{4,}", "\\[(?:TK|tk|TODO|todo|TBD|tbd|to come|(?:(?:[Ff]irst|[Ll]ast|[Ff]ull|[Cc]ompany|[Pp]roduct|[Bb]rand|[Pp]lace|[Cc]ity|[Tt]own|[Ss]treet|[Cc]haracter)[ _])?(?:[Nn]ame|NAME)|[Dd]ate|DATE|[Pp]lace|[Ll]ink|LINK|URL|url|[Ss]ource|[Yy]our [^\\]\\n]{1,40})\\]"];
/** In a script, square brackets say what is shown or played. */
const INSERT = "\\[(?:[Ii]nsert|INSERT|[Aa]dd|ADD|[Ff]ill in) [^\\]\\n]{1,60}\\]";

/**
 * The checks of a work's own text. A host that has the parts gives them, so a check can say where something is. Otherwise `subject.text` is read, and without either there are none:
 * a book is too long to be kept in the subject, so whoever plays the test has to bring it.
 */
export function writingChecks(subject: Subject, given?: readonly Pick<Piece, "title" | "text">[]): Check[] {
  const parts = given ?? [{ title: "", text: subject.text ?? "" }], form = Object.hasOwn(BARS, subject.fields.form ?? "") ? subject.fields.form! : FIRST[subject.type], bar = form === undefined ? undefined : BARS[form];
  if (!bar || !parts.some((p) => visible(p.text))) return [];
  const flow = parts.map((p) => ({ title: p.title.replace(/\s+/g, " ").trim(), text: unwrapped(p.text) })), all = flow.flatMap((p) => sentencesOf(p.text, p.title)), words = all.reduce((n, s) => n + s.words.length, 0);
  if (!words) return [];
  const out: Check[] = [], add = (...a: Parameters<typeof check>) => out.push(check(...a)), says = (s: string) => `“${cutWords(s.slice(0, 1000).toWellFormed().replace(/\s+/g, " "), 160)}”`;

  const seconds = Math.max(5, Math.round((words / bar.pace) * 12) * 5), minutes = Math.round(words / bar.pace), time = bar.said && seconds < 90 ? `${seconds} seconds` : minutes < 90 ? plural(Math.max(1, minutes), "minute") : `${count(Math.round((words / bar.pace / 60) * 2) / 2)} hours`;
  const off = bar.least && words < bar.least[0] ? bar.least[1] : bar.most && words > bar.most[0] ? bar.most[1] : "";
  add("length", "layout", "Length", off ? "warning" : "pass", `${words === 1 ? "1 word" : `${count(words)} words`}, about ${time} ${bar.said ? (form === "children" ? "to read aloud" : "to say") : bar.talk === "names" ? "when played" : "to read"}.${off ? ` ${off}` : ""}`);

  if (bar.grade !== undefined) {
    const spoken = all.flatMap((s) => s.words);
    if (words < 100) add("level", "words", "Reading level", "notChecked", "The text is too short to tell.");
    else if (!isEnglish(spoken)) add("level", "words", "Reading level", "notChecked", "climbOS can tell the reading level of English only.");
    else {
      // Flesch and Kincaid's formula, which counts the words in a sentence and the syllables in a word.
      const grade = Math.max(1, Math.round(0.39 * (words / all.length) + (11.8 * spoken.reduce((n, w) => n + syllables(w), 0)) / words - 15.59)), hard = grade > bar.grade;
      add("level", "words", "Reading level", hard ? "warning" : "pass", `${grade > 12 ? "About university level" : `About school grade ${grade}, or age ${grade + 5} to ${grade + 6}`}, going by the length of its sentences and words.${hard ? " That is hard going for many of its readers." : ""}`);
    }
  }

  const byLength = [...all].sort((a, b) => b.words.length - a.words.length), over = byLength.filter((s) => s.words.length > bar.longest), many = over.length * 50 > all.length;
  add("sentences", "words", "Longest sentences", many ? "warning" : "pass", `The longest has ${plural(byLength[0]!.words.length, "word")}. ${over.length ? `${plural(over.length, "sentence")} of ${count(all.length)} ${over.length === 1 ? "has" : "have"} more than ${bar.longest}.${many ? ` ${bar.said ? "They are hard to say in one breath and to follow by ear." : "Read them aloud to hear whether they hold."}` : ""}` : `None has more than ${bar.longest}.`}`,
    over.slice(0, 5).map((s) => `${s.part ? `${s.part}, ` : ""}${s.words.length} words: ${says(s.text)}`));

  if (bar.talk) {
    const n = flow.reduce((sum, p, i) => sum + (bar.talk === "quotes" ? quotedWords(p.text) : linesSpoken(parts[i]!.text)), 0), share = Math.round((n / words) * 100);
    if (!n && bar.talk === "names") add("dialogue", "words", "Share of dialogue", "notChecked", "climbOS found no names in capitals over or before what people say, so it can't tell who speaks.");
    else add("dialogue", "words", "Share of dialogue", "pass", n ? `About ${Math.max(1, share)}% of the words are spoken.` : "No spoken lines were found.");
  }

  if (bar.prose) {
    const runs: Sentence[][] = [];
    for (const s of all) { const last = runs.at(-1); if (last && last[0]!.part === s.part && last[0]!.words[0]!.toLowerCase() === s.words[0]!.toLowerCase()) last.push(s); else runs.push([s]); }
    const same = runs.filter((r) => r.length >= 4).sort((a, b) => b.length - a.length), often = same.length * 5000 > words;
    add("openings", "words", "Repeated openings", often ? "warning" : "pass", same.length ? `${same.length === 1 ? "Once" : `${count(same.length)} times`}, four or more sentences in a row start with the same word. Some of that may be on purpose.` : "Never do four sentences in a row start with the same word.",
      same.slice(0, 5).map((r) => `${r[0]!.part ? `${r[0]!.part}, ` : ""}${r.length} in a row with “${r[0]!.words[0]}”: ${says(r.slice(0, 12).map((s) => s.text).join(" "))}`));
  }

  const later = new RegExp([...LATER, ...(bar.prose ? [INSERT] : [])].join("|"), "gu");
  const blanks = flow.flatMap((p) => [...p.text.matchAll(later)].map((m) => {
    // The words around it on its own line, so the writer can find it.
    const before = p.text.slice(Math.max(0, m.index - 40), m.index).split("\n").at(-1)!, cut = before.length === 40, after = p.text.slice(m.index, m.index + 200).split("\n")[0]!;
    return `${p.title ? `${p.title}: ` : ""}“${cut ? "…" : ""}${cutWords(((cut ? before.replace(/^\S* /, "") : before) + after).toWellFormed().trim(), 100)}”`;
  }));
  add("blanks", "substance", "Unfinished places", blanks.length ? "warning" : "pass", blanks.length ? `${plural(blanks.length, "place")} ${blanks.length === 1 ? "looks" : "look"} unfinished.` : "No TK, TODO or empty blank was found.", [...new Set(blanks)]);
  return out;
}
