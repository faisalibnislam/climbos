// The free checks of a job application, a CV, a message, an invitation and a fundraiser. Each looks for one thing in the words and says whether it was found.
// They warn at most and never lower a grade. A CV's never judge the person: they only say that a private detail is there.
import { docChecks, hasPhone, proves } from "./docChecks.ts";
import { words, type DocFacts } from "./doc.ts";
import { plural } from "./figures.ts";
import { sumsIn } from "./pay.ts";
import type { Check, CheckArea, Subject } from "./types.ts";

type Found = Exclude<Check["result"], "fail">;
const check = (id: string, area: CheckArea, title: string, result: Found, detail: string, examples: string[] = []): Check => ({ id, area, title, result, detail, examples: examples.slice(0, 12), weight: 0 });
const list = (all: string[]) => new Intl.ListFormat("en-GB").format(all);
const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/u;
/** Whether a text is English, going by its small words: two different ones are enough, as a CV or a card has few. */
const COMMON = new Set("the and of for with you is are we to our from my your at i this will".split(" "));
const inEnglish = (text: string) => new Set((text.toLowerCase().match(/\p{L}+/gu) ?? []).filter((w) => COMMON.has(w))).size > 1;
const NOT_ENGLISH = "climbOS looks for this in English only.", NO_WORDS = "There are no words behind the picture to check.";
/** Every one of these as words of their own, in any case. */
const said = (...all: string[]) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${all.join("|")})(?![\\p{L}\\p{N}])`, "iu");
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

// ---- Job application

const MOST_APPLICATION = 300;
/** Words that say little about a job: "Senior Baker (m/f/d), part time" is still a baker. */
const SMALL = new Set("a an and the of for in at to with or on by as from our your you we is are be been will can may must should have has had not no this that these those it its their they who what which when where how all any more most other some such than then also into over under per via etc about up out new role job jobs work working worker team company position candidate candidates applicant applicants apply application applications join look looking looks seek seeking need needs needed want wants wanted ideal ideally plus strong good great excellent ability able experience experienced skill skills knowledge requirement requirements responsibilities responsible duties include includes including years year least minimum preferred required essential desirable full part time day days week weeks month months hour hours pay salary benefits offer offers based within across using use used help helping ensure support every each both own well high very people person someone us me my he she his her them if do does m f d w x".split(" "));
const stem = (w: string) => w.toLowerCase().replace(/[’']s$/, "").replace(/(?:ies)$/, "y").replace(/(?<=\p{L}{3})(?:ing|ed|es|s)$/u, "");
const wordsOf = (t: string) => t.match(/[\p{L}\p{N}][\p{L}\p{N}+#.’'-]*[\p{L}\p{N}+#]|[\p{L}\p{N}]/gu) ?? [];
/** `role` is the job as its sender named it, or nothing when they didn't. */
export function applicationChecks(mail: { subject: string; text: string }, role: string): Check[] {
  const out: Check[] = [], n = words(mail.text), asked = wordsOf(role).filter((w) => !SMALL.has(w.toLowerCase())), subject = new Set(wordsOf(mail.subject).map(stem));
  if (asked.length) {
    const named = asked.some((w) => subject.has(stem(w)));
    out.push(check("jobNamed", "substance", "The job in the subject line", named ? "pass" : "warning", named ? "The subject line names the job." : `The subject line doesn’t name the job, “${role.trim().slice(0, 80)}”.`));
  }
  out.push(check("mailLength", "layout", "Length", n > MOST_APPLICATION ? "warning" : "pass", `${plural(n, "word")}.${n > MOST_APPLICATION ? ` That is long for an email with an application. Most of it can stand in the CV.` : ""}`));
  const reach = hasPhone(mail.text) || EMAIL.test(mail.text) || /https?:\/\/|(?<![\p{L}\p{N}@.-])(?:[a-z0-9-]+\.)+[a-z]{2,}\//iu.test(mail.text);
  out.push(check("reach", "substance", "Phone number or link", reach ? "pass" : "warning", reach ? "The email gives a phone number, an address or a link." : "No phone number, address or link was found in the email. A reply still reaches you."));
  return out;
}

// ---- CV

const MOST_PAGES = 2, MOST_CV_WORDS = 1000;
/** What most employers don't need, by what it is called. A job in nursing, a charity's name or the age of the children somebody taught isn't one. */
const PRIVATE: [called: string, re: RegExp][] = [
  ["a date of birth", said("date of birth", "d\\.?o\\.?b\\.?(?= ?[:.\\d])", "born (?:on|in) (?:\\d|" + MONTH + ")[^\\n]{0,20}", "birth ?date", "birthday(?= ?:)")],
  ["an age", /(?:^|\n)[^\p{L}\n]*age ?[:–-] ?\d{2}(?!\d)|(?<![\p{L}\p{N}])(?:i am|i['’]m|aged) \d{2}(?= years old|[,.]|\s*$)|(?<!\d)\d{2} years old(?!\p{L})/imu],
  ["a marital status", /(?:marital|civil|family) status|(?:^|\n)[^\p{L}\n]*(?:single|married|divorced|widowed)[^\p{L}\n]*(?=\n|$)/iu],
  ["children", /(?<!\p{L})(?:mother|father|parent) of (?:\d|one|two|three|four|five)(?!\p{L})|(?:^|\n)[^\p{L}\n]*children ?:/iu],
  ["a nationality", /(?:^|\n)[^\p{L}\n]*(?:nationality|citizenship|place of birth|ethnicity|ethnic origin|race) ?[:–-]/iu],
  ["a gender", /(?:^|\n)[^\p{L}\n]*(?:gender|sex) ?[:–-]/iu],
  ["a faith", /(?:^|\n)[^\p{L}\n]*(?:religion|faith|denomination) ?[:–-]/iu],
  ["a health detail", /(?:^|\n)[^\p{L}\n]*(?:health|disability|disabilities|blood (?:group|type)|height|weight) ?[:–-]/iu],
];
/** Words of the ad that the CV doesn't have: those the ad says twice, and those it names as needed. Said as they stand in the ad. */
function missing(ad: string, cv: string): string[] {
  const has = new Set(wordsOf(cv).map(stem)), seen = new Map<string, { word: string; n: number; needed: boolean }>();
  for (const line of ad.split(/[\n.!?;•]+/)) {
    const needed = /(?<!\p{L})(?:need|must|requir|experience|essential|certif|degree|licen[cs]e|knowledge|skills?|fluen|qualif)/iu.test(line);
    for (const w of wordsOf(line)) {
      const key = stem(w);
      if (key.length < 3 || SMALL.has(w.toLowerCase()) || SMALL.has(key) || /^\d/.test(w) || has.has(key)) continue;
      const x = seen.get(key) ?? { word: w.toLowerCase() === w || /[A-Z].*[A-Z]/.test(w) ? w : w.toLowerCase(), n: 0, needed: false };
      seen.set(key, { ...x, n: x.n + 1, needed: x.needed || needed });
    }
  }
  return [...seen.values()].filter((x) => x.needed || x.n > 1).sort((a, b) => Number(b.needed) + b.n - Number(a.needed) - a.n).map((x) => x.word).slice(0, 12);
}
/** How it was shown, as for any document, and what a CV is looked through for. */
export function cvChecks(subject: Subject, facts?: DocFacts): Check[] {
  if (!facts) return [];
  const shown = docChecks({ ...subject, type: "onePager", fields: { form: "leadMagnet" } }, facts).filter((c) => c.id !== "next" && c.id !== "pages"), text = [...facts.sheets.map((s) => s.text), facts.edges ?? ""].join("\n"), n = facts.sheets.reduce((sum, s) => sum + s.words, 0), mute = facts.scanned || n === 0, ad = subject.fields.ad?.trim() ?? "";
  /** What was looked for in the words. What isn't found in a part of them may still be there. */
  const part = facts.total > facts.shown || facts.trimmed === true || facts.sheets.some((s) => words(s.text) < s.words), out: Check[] = [];
  const look = (id: string, title: string, found: boolean, yes: string, no: string, english = true) => out.push(check(id, "substance", title, found ? "pass" : mute || part || (english && !inEnglish(text)) ? "notChecked" : "warning", found ? yes : mute ? NO_WORDS : part ? "Only a part of it was read, and it wasn’t found there." : english && !inEnglish(text) ? NOT_ENGLISH : no));
  // Pasted text has no pages of its own, so it goes by its words.
  const long = facts.drawn ? facts.total > MOST_PAGES : n > MOST_CV_WORDS;
  out.push(check("cvLength", "layout", "Length", long ? "warning" : "pass", `${facts.drawn ? plural(facts.total, "page") : plural(n, "word")}.${long ? " Most employers look at one or two pages." : ""}`));
  const mail = EMAIL.test(text), phone = hasPhone(text);
  look("contact", "How to reach you", mail || phone, mail && phone ? "An email address and a phone number are there." : mail ? "An email address is there." : "A phone number is there.", "No email address or phone number was found.", false);
  const years = new Set(text.match(/(?<!\d)(?:19[5-9]|20[0-4])\d(?!\d)/g) ?? []);
  look("dates", "Dates", years.size > 0, `It gives ${plural(years.size, "different year")}.`, "No year was found, so nobody can tell when each job was.", false);
  look("results", "Results in numbers", proves(text), "At least one result has a number.", "No result with a number was found, such as a share, a sum or how many.");
  if (ad) {
    const gone = mute ? [] : missing(ad, text), unread = mute || part || !inEnglish(ad);
    out.push(check("ad", "substance", "Words of the job ad", unread ? "notChecked" : gone.length ? "warning" : "pass", mute ? NO_WORDS : part ? "Only a part of the CV was read." : unread ? NOT_ENGLISH : gone.length ? "The ad uses these words and the CV doesn’t. Add only those that are true of you." : "The words the ad stresses are in the CV.", unread ? [] : gone));
  }
  const told = mute ? [] : PRIVATE.flatMap(([called, re]) => (re.test(text) ? [called] : []));
  out.push(check("private", "substance", "Private details", mute ? "notChecked" : told.length ? "warning" : "pass", mute ? NO_WORDS : told.length ? `It gives ${list(told)}. Most employers don’t need ${told.length === 1 ? "this" : "these"}.` : "No age, family, origin, faith or health was found in the words. climbOS doesn’t look for a photo."));
  return [...shown, ...out];
}

// ---- Everyday

/** One thing that should be in a short text. Nothing can be said of a picture, nor of another language. */
const looking = (text: string, picture: boolean) => (id: string, title: string, found: boolean, yes: string, no: string): Check => {
  const mute = !text.trim(), unread = !found && (mute || !inEnglish(text));
  return check(id, "substance", title, found ? "pass" : unread ? "notChecked" : "warning", found ? yes : mute ? (picture ? "The words are in a picture, which climbOS doesn’t read here." : "There are no words to check.") : unread ? NOT_ENGLISH : picture ? `${no} It may be in the picture.` : no);
};
const DAY = said(`(?:mon|tues|wednes|thurs|fri|satur|sun)days?`, `\\d{1,2}(?:st|nd|rd|th)?(?: of)? ${MONTH}`, `${MONTH}\\.? \\d{1,2}(?:st|nd|rd|th)?`, "\\d{1,2}[./]\\d{1,2}[./]\\d{2,4}", "\\d{4}-\\d{2}-\\d{2}", "tomorrow", "tonight", "today", "new year['’]s eve", "christmas eve");
const TIME = said("\\d{1,2}(?:[:.]\\d{2})? ?[ap]\\.?m\\.?", "(?:[01]?\\d|2[0-3])[:h][0-5]\\d", "\\d{1,2} o['’]clock", "noon", "midday", "midnight", "(?:half|quarter) (?:past|to) \\p{L}+", "all day");
const PLACE = said("(?:where|venue|place|address|location) ?:[^\\n]*\\p{L}[^\\n]*", "at (?:our|my|the|his|her|their) \\p{L}+", "(?:on|via|over|by) (?:zoom|teams|google meet|video|facetime)", "online", "\\d{1,5}[a-z]? (?:\\p{L}[\\p{L}'’.-]*,? ){1,4}(?:street|st|road|rd|avenue|ave|lane|ln|drive|square|place|close|way|court|hall|park)", "(?:town|village|church|community|city) hall");
const ANSWER = said("r\\.?s\\.?v\\.?p\\.?", "(?:let|tell) (?:me|us) know", "(?:please )?(?:reply|answer|respond|confirm)(?: by| to| before| with| if| whether| here)?", "are you coming", "can you (?:make it|come)", "no need to (?:reply|answer|let)");
/** `picture` when it is a card with pictures, whose words nobody typed. */
export function invitationChecks(text: string, picture = false): Check[] {
  const look = looking(text, picture);
  return [
    look("day", "The day", DAY.test(text), "A day or a date is there.", "No day or date was found."), look("time", "The time", TIME.test(text), "A time is there.", "No time was found."),
    look("place", "The place", PLACE.test(text), "A place is there.", "No place was found."), look("answer", "How to answer", ANSWER.test(text), "It says how to answer, or that nobody has to.", "Nothing says how to answer, or by when."),
  ];
}
const FOR_WHOM = said("(?:for|help|helping|support|supporting) (?:my|our|his|her|their|the|little)? ?\\p{L}+", "(?:i['’]?m|i am|we are|we['’]re|my name is|this is) \\p{L}+"), USE = said("(?:money|funds?|donations?|gifts?|it|this|everything|£|\\$|€)[^.!?\\n]{0,60}(?:pays?|goes?|go|covers?|buys?|will (?:pay|go|cover|buy|fund|help))", "(?:to|will) (?:pay for|cover|buy|fund|build|repair|replace|rebuild)", "raising[^.!?\\n]{0,40} (?:for|to)", "costs? of");
export function fundraiserChecks(text: string, picture = false): Check[] {
  const look = looking(text, picture), sum = sumsIn(text).some((s) => /\p{Sc}|\d\d/u.test(text.slice(s.at, s.end)));
  // "Please help us" names nobody. A name does: a word with a capital that starts no sentence.
  const who = FOR_WHOM.test(text) && /(?<=[\p{Ll},] )\p{Lu}\p{Ll}+/u.test(text);
  return [
    look("who", "Who it is for", who, "It names somebody.", "No name was found of who needs the help or who is asking."), look("sum", "How much", sum, "A sum is there.", "No sum was found, so nobody can tell how much is needed."),
    look("use", "What it is for", USE.test(text), "It says what the money does.", "Nothing was found that says what the money pays for."),
  ];
}
const MOST_MESSAGE = 200;
export function messageChecks(text: string): Check[] {
  const n = words(text), long = n > MOST_MESSAGE;
  return n ? [check("messageLength", "layout", "Length", long ? "warning" : "pass", `${plural(n, "word")}.${long ? " On a phone that is several screens, and people skim what is that long." : ""}`)] : [];
}
