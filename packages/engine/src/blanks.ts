// Blanks in a mass email, a Word file or a deck, such as {{first_name}} or [Company Name]. A sending tool or a person fills them in for each receiver, so a test does the same for each reader.
import { fnv1a } from "./hash.ts";
import type { Persona, Setup, SubjectType } from "./types.ts";

export type BlankKind = "name" | "first" | "last" | "company" | "job" | "city" | "country" | "industry" | /** The name of whoever sends it. */ "sender" | /** Only the person who wrote it knows what goes here. */ "own";
export type Blank = { /** As it is written. */ raw: string; kind: BlankKind; /** What the sending tool puts there when it knows nothing. */ fallback: string | null };
/** What the person's own blanks are filled with: a line for each reader, by blank and reader, or one text for everyone. */
export type Fills = { /** Left as they are, for someone who wants to see what readers make of that. */ off?: boolean; /** The blanks the test has, once it has been drawn. */ found?: Blank[]; each?: Record<string, Record<string, string>>; all?: Record<string, string> };

/** {{x}}, *|X|*, %X%, <<X>>, [X], {x} and Word's own «X», which never has a space in it. A name begins and ends with a letter or a sign, so the space around it is read in one way only and a long stretch of it costs nothing. */
const MARKS = /\{\{\s*([^{}\s](?:[^{}\n]{0,118}?[^{}\s])?)\s*\}\}|\*\|\s*([^|*\s](?:[^|*\n]{0,38}?[^|*\s])?)\s*\|\*|%([A-Z][A-Z0-9_]{2,40}|unsub[a-z_]{2,30})%|<<\s*([A-Za-z][A-Za-z _]{1,40}?)(?:(?<=\S)\s*)?>>|\[([A-Z][^[\]\n]{1,40})\](?!\()|(?<!\{)\{([A-Za-z][A-Za-z_ ]{1,40})\}(?!\})|«([A-Za-zÀ-ÿ][\wÀ-ÿ]{1,40})»/g;
/** {Hi|Hello|Hey}: the tool sends each receiver one of them. */
const SPIN = /(?<![{$])\{([^{}|\n]{1,80}(?:\|[^{}|\n]{0,80}){1,9})\}(?!\})/g;
/** What a tool puts in for itself, such as the link to unsubscribe. The person never types those. */
const TOOLS = /unsub|optout|archive|preference|viewin|webversion|browser|currentyear|^year|^list|^if|^else|^end|^mc|^date|^html|address$|^random$/;
const KNOWN: [BlankKind, RegExp][] = [
  ["first", /^(first|given)(name)?$|^fname$/], ["last", /^(last|family)(name)?$|^(lname|surname)$/],
  ["name", /^((full|contact|recipient|lead|prospect|customer|hiringmanagers?|manager|recruiter)?name|hiringmanager|recruiter)$/],
  ["company", /^(company|client|organi[sz]ation|business|account|employer|firm)(name)?$/], ["job", /^(job)?(title|role|position)$|^occupation$/],
  ["city", /^(city|town|location|region|state)$/], ["country", /^country$/], ["industry", /^(industry|sector)$/],
];
/** Whose a blank is when it says so: {{sender.name}}, {{organization.name}}, [Your Name]. The reader's own things never go there. */
const MINE = /^(sender|organi[sz]ation|org|product|shop|store|brand|agent|signature|from|my|our|your|accountowner|accountexecutive|owner)/;
const letters = (t: string) => t.replace(/[^A-Za-z]/g, "").toLowerCase();
/** The same for the reader: {{ customer.first_name }}, {{subscriber.name}}, [Customer Name]. Nothing around such a blank makes it the sender's. */
const READERS = "customer|contact|lead|prospect|subscriber|user|recipient|receiver|reader|member|person|profile|guest|attendee|buyer|shopper|client|patient|donor|student|visitor|hiringmanagers?|recruiter";
const THEIRS = new RegExp(`^(?:${READERS}|(?:order|checkout)|(?:shipping|billing)(?:address)?)$`), THEIR_NAME = new RegExp(`^(?:${READERS})(?=(?:first|last|full|given|family)?name$)`);
const namesReader = (name: string) => { const path = name.split(".").map(letters); return path.slice(0, -1).some((x) => THEIRS.test(x)) || THEIR_NAME.test(path.at(-1)!); };
function kindOf(name: string, square = false, /** Somebody writes to one person and typed it. */ own = false): BlankKind | null {
  const path = name.split(".").map(letters), key = path.at(-1)!, owner = path.length > 1 ? path.at(-2)! : "", whole = path.join("");
  // No tool fills in the address or the day of a letter, nor "[List of courses]" and "[End date]" in a CV.
  if (!key || (own ? /unsub|optout|viewin|webversion/ : TOOLS).test(key)) return null;
  const mine = MINE.exec(whole)?.[0];
  // "Organization" on its own is the receiver's, as in most templates. With something after it, it is the sender's account.
  if (mine && whole !== mine && whole !== `${mine}name` || mine && owner) return /^(first|full|last)?name$/.test(whole.slice(mine!.length)) && /^(sender|agent|signature|from|my|your|account|owner)/.test(mine!) ? "sender" : "own";
  if (mine && /^(sender|agent|my|your|from|owner)/.test(mine)) return whole === `${mine}name` ? "sender" : "own";
  if (key === "name" && /^(company|account|client|business|employer)$/.test(owner)) return "company";
  const known = (k: string) => KNOWN.find(([, r]) => r.test(k))?.[0], kind = known(key) ?? known(key.replace(THEIR_NAME, "")) ?? "own";
  // "For the [Position] role" is the job that is offered or applied for. In {{title}} a tool puts the receiver's own.
  return square && kind === "job" ? "own" : kind;
}

/** Whether only spaces stand before this place on its line. Looks back from there, as a text can hold a hundred thousand blanks. */
function startsLine(text: string, at: number): boolean { while (at > 0 && (text[at - 1] === " " || text[at - 1] === "\t")) at--; return at === 0 || text[at - 1] === "\n"; }

// Whose a blank is. [Name] is the reader's in "Dear [Name]" and the writer's in "My name is [Name]".

/** What one person writes to another. Where the words around a blank typed by hand don't say whose it is, the person is asked. In a mass email it is the receiver's, as every sending tool takes it. */
const PERSONAL: readonly (SubjectType | undefined)[] = ["application", "cv", "message", "invitation"];
/** One blank or more right before this one, as in "[First Name] [Last Name]". Both are the same person's. */
const BESIDE = /(?:(?:\[[^[\]\n]{1,60}\]|\{{1,2}[^{}\n]{1,60}\}{1,2}|«[^»\n]{1,60}»|<<[^<>\n]{1,60}>>|\*\|[^|\n]{1,60}\|\*)[ \t]+)+$/;
const START_OF = "(?:^|\\n|[.!?][ \\t]+)[ \\t]*", TITLE = "(?:mr|mrs|ms|miss|mx|dr|prof|professor|herr|herrn|frau|monsieur|madame|mme|m|señora?|sra?|signora?|meneer|mevrouw|dhr|mw|senhora?)\\.?";
/** The start of a letter, in the languages people write to each other in here. */
const GREETED = new RegExp(`${START_OF}(?:dear|hi|hello|hey|hiya|good (?:morning|afternoon|evening|day)|greetings|welcome|to|hallo|liebe[rs]?|guten (?:tag|morgen|abend)|sehr geehrte[rs]?|moin|servus|bonjour|bonsoir|salut|ch[eè]re?s?|hola|buen[oa]s (?:días|tardes|noches)|estimad[oa]s?|querid[oa]s?|ciao|buongiorno|buonasera|gentil[ei]|egregi[oa]|beste|geachte|hoi|goede(?:morgen|middag|navond)|olá|bom dia|boa (?:tarde|noite)|prezad[oa]s?|car[oaie])(?:[ ,:]+(?:there|again|${TITLE}))*[ ,:]*$`, "iu");
/** Somebody says who they are. */
const INTRODUCED = /(?<![\p{L}\p{N}])(?:my name is|my name[’']s|i am|i[’']m|this is|ich bin|ich heiße|mein name ist|je m[’']appelle|je suis|me llamo|mi nombre es|soy|mi chiamo|sono|mijn naam is|ik ben|ik heet|o meu nome é|meu nome é|chamo-me|me chamo|eu sou)[ \t]+$/iu;
/** Someone who is spoken of and isn't the reader: "RSVP to [Name]", "with love from [Name]". */
const OTHERS = /(?<![\p{L}\p{N}])(?:(?:r\.?s\.?v\.?p\.?|respond|reply|answer|write|speak|talk|call|text|phone|ring|contact|email|get in touch|let)(?: (?:by|before) [^.\n]{1,30}?)?(?:,? (?:to|with|via))?:?|from|von|vom|de la part de|de parte de|van)[ \t]+$/iu;
const CLOSINGS = "(?:(?:with |all |my |our |much |lots of |many |kind(?:est)? |best |warm(?:est)? |very )*(?:regards|wishes|love|thanks|thank you|cheers|hugs|kisses|best|sincerely|faithfully|truly|warmly|respectfully|gratefully|xx?x?)|yours(?: (?:sincerely|faithfully|truly|ever))?|see you(?: (?:soon|then|there))?|(?:viele|liebe|herzliche|beste|freundliche|schöne) grü(?:ß|ss)e|mit (?:freundlichen|besten|herzlichen|lieben) grü(?:ß|ss)en|grü(?:ß|ss)e|gru(?:ß|ss)|hochachtungsvoll|herzlichst?|eure?|deine?|vielen dank|danke|lg|mfg|(?:bien )?cordialement|bien à (?:vous|toi)|amicalement|(?:sincères |meilleures )?salutations|bises|bisous|merci|(?:un |atentos |cordiales )?saludos?|atentamente|cordialmente|(?:un )?abrazo|gracias|(?:cordiali |distinti )?saluti|(?:un )?abbraccio|grazie|(?:met )?(?:vriendelijke|hartelijke) groet(?:en)?|groet(?:en|jes)?|liefs|bedankt|(?:com os melhores )?cumprimentos|atenciosamente|abraços?|obrigad[oa])";
/** A line of its own that ends a letter, such as "Kind regards," or "Many thanks for your time,". What stands under it is whoever wrote. */
const CLOSED = new RegExp(`^${CLOSINGS}(?:[ ,]+[\\p{L}’']+){0,5}[ \\t]*[,.!–—-]*$`, "iu");
export const endsLetter = (line: string) => CLOSED.test(line.trim());
/** The same with the name behind it. "Thanks, [Name]" can be said to the reader as well, so it isn't one of these. */
const CLOSED_HERE = new RegExp(`(?:^|\\n|[.!?][ \\t]+)[ \\t]*(?!(?:many |much |very )*(?:thanks|thank you|cheers|danke|vielen dank|merci|gracias|grazie|bedankt|obrigad[oa]))${CLOSINGS}[ \\t]*[,.!–—-]*[ \\t]*[–—-]?[ \\t]*$`, "iu");
/** Closings that also begin a mail: "Thanks, Ann! We got your order." */
const THANKS = /^(?:many |much |very )*(?:thanks|thank you|cheers|see you|danke|vielen dank|merci|gracias|grazie|bedankt|obrigad[oa])(?!\p{L})/iu;
/** Where the letter itself is over: a P.S., the mail that was answered, and what a sending tool puts at the end. */
const BELOW = /^(?:p\. ?s\.?|ps[:.]|nb[:.]|--|_{3,}|-{3,}|>|©|\(c\)|on .{4,80} wrote:|(?:am|le|el|il|op) .{4,80}:$|from:|sent from|unsubscribe|view (?:this|it|in)|manage (?:your )?preferences|you(?:[’']re| are)? (?:receiv|get)|you signed up|abmelden|abbestellen|se désabonner|darse de baja|annulla|uitschrijven)/i;
/** Whether the text goes on after a name, so that nobody has signed there. The first line is what is left of the name's own. */
function goesOn(after: string, strict: boolean): boolean {
  const [own = "", ...lines] = after.split("\n");
  if (/^[ \t]*!/.test(own) || /^[ \t]*,[ \t]*\p{Ll}/u.test(own) || /\p{L}[^\n]*[.!?][ \t]*$/u.test(own)) return true;
  let few = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (BELOW.test(line)) return false;
    if (line.length > 60 || (/[.!?:]$/.test(line) && line.split(/\s+/).length > 2) || line.split(/\s+/).length > 7) return true;
    // "Order 1042" and "Total $20" are no job and no company.
    if (strict && (/^(?:order|invoice|total|bestellung|commande|pedido|ordine)(?!\p{L})/iu.test(line) || ++few > 4)) return true;
  }
  return false;
}
/** Whether a place is in the lines under the end of a letter. In a mail to many people nothing may follow them. */
function signed(before: string, after: string, toMany: boolean): boolean {
  const end = closing(before, after);
  if (end === null) return false;
  const thanks = THANKS.test(end);
  return !((toMany || thanks) && goesOn(after, thanks));
}
/** The words that end the letter above a place, or null. */
function closing(before: string, after: string): string | null {
  if (CLOSED_HERE.test(before) && /^[ \t]*[.!]?[ \t]*(?:\n|$)/.test(after)) return "";
  const lines = before.split("\n"), own = lines.pop()!;
  // Name, job, company, town: up to five short lines, with nothing told between them.
  if (own.trim().length > 60) return null;
  for (let n = 0; n < 6 && lines.length; n++) {
    const line = lines.pop()!.trim();
    // One that nothing stands above is how the mail begins.
    if (CLOSED.test(line)) return THANKS.test(line) && !lines.some((l) => l.trim()) ? null : line;
    if (line.length > 60 || /[.!?]$/.test(line) || (!line && !CLOSED.test(lines.findLast((l) => l.trim())?.trim() ?? ""))) return null;
  }
  return null;
}
/** The company somebody applies to, by the words before it. "My current role at [Company]" is another one. */
const APPLIES = /(?:\b(?:role|position|job|opening|vacancy|team|opportunity|internship|apprenticeship|work|working|join|joining)\b(?:[ \t]+(?:here|again))?(?:[ \t]+(?:at|for|with|in))?|\bto join)[ \t]+(?:the[ \t]+)?$/i, BEFORE_NOW = /\b(?:my|current(?:ly)?|previous(?:ly)?|last|former(?:ly)?|worked|was|were|have been|since|left)\b[^.!?\n]*$/i;
/** Whose a blank is that would be the reader's, where it stands. */
function whose(kind: Exclude<BlankKind, "own" | "sender">, byHand: boolean, type: SubjectType, near: string, after: string, /** The blank says itself that it is the reader's. */ named: boolean): BlankKind {
  // A CV speaks of one person, and that is the one who applies: the name, the employer and the town in it are theirs.
  if (type === "cv") return "own";
  if (named) return kind;
  const name = kind === "name" || kind === "first" || kind === "last", before = near.replace(BESIDE, "");
  if (name && INTRODUCED.test(before) && !/^[’']s(?!\p{L})/u.test(after)) return "sender";
  if (signed(before, after, !PERSONAL.includes(type))) return name ? "sender" : "own";
  if (name && OTHERS.test(before)) return "own";
  if (!byHand || !PERSONAL.includes(type) || GREETED.test(before)) return kind;
  // "[Name], are you there?" and "Can you come, [Name]?"
  if (name) return (!before.trim() && /^[ \t]*[,!:]/.test(after)) || (/,[ \t]*$/.test(before) && /^[ \t]*\?/.test(after)) ? kind : "own";
  return kind === "company" && APPLIES.test(before) && !BEFORE_NOW.test(before) ? kind : "own";
}
/** Where a text stands in a longer one, so that a blank in it is read with what is around it. */
type Around = { whole: string; at: number };
/** The blank a match stands for, or null when it only looks like one. `text` is what was searched. Without a `type` every name and company is the reader's, as it was once, and as a test that began then goes on. */
function read(m: RegExpMatchArray, text: string, type?: SubjectType, around: Around = { whole: text, at: 0 }): Blank | null {
  const [raw, braces, bars, percent, arrows, square, single, word] = m;
  const [name = "", ...rest] = (braces ?? bars ?? percent ?? arrows ?? square ?? single ?? word ?? "").split("|"), kind = kindOf(name.trim(), square !== undefined, square !== undefined && PERSONAL.includes(type));
  if (!kind) return null;
  const at = around.at + m.index!, near = around.whole.slice(Math.max(0, at - 400), at), after = around.whole.slice(at + raw.length, at + raw.length + 600);
  // With no sentence behind it, it is something to fill in, such as [Address], unless a picture is to go there. "[Job Title] at [Company]" in a CV is that too.
  const alone = square !== undefined && PERSONAL.includes(type) && (type === "cv" || !/^[ \t]+[\p{L}\p{N}]/u.test(after)) && !/photo|picture|image|logo|card|map/i.test(name);
  // A label at the start of a line, such as "[Case study] How we…", isn't a blank. Nor is a word in braces that no tool would name, or one in «French quotation marks».
  if (kind === "own" && !alone && ((square !== undefined && startsLine(text, m.index!)) || ((single ?? word) !== undefined && !/_/.test(name)))) return null;
  const given = rest.join("|").trim().replace(/^default\s*:\s*/i, "").replace(/^(["'])(.*)\1$/, "$2");
  // What Word calls a title is Mr or Ms, which only the sender knows.
  return { raw, kind: word === "Title" ? "own" : type && kind !== "own" && kind !== "sender" ? whose(kind, square !== undefined, type, near, after, namesReader(name) && !(square !== undefined && PERSONAL.includes(type) && /^contact/i.test(name))) : kind, fallback: rest.length ? given : null };
}
/** Every blank of a text or of several, once each, in the order they come. One that is the reader's in one place and the writer's in another is there twice, once as each. */
export function blanksIn(text: string | undefined | readonly (string | null | undefined)[], type?: SubjectType): Blank[] {
  const found = new Map<string, Blank>();
  for (const t of typeof text === "string" ? [text] : text ?? []) for (const m of (t ?? "").matchAll(MARKS)) { const b = read(m, t!, type), key = `${b?.kind} ${b?.raw}`; if (b && !found.has(key)) found.set(key, b); }
  return [...found.values()];
}
/** Where each blank of a text stands. */
export const blankPlaces = (text: string): { at: number; raw: string }[] => [...text.matchAll(MARKS)].flatMap((m) => (read(m, text) ? [{ at: m.index, raw: m[0] }] : []));
/** The types whose words a tool or a person would fill in before sending. An ad, a post or a listing is the same for everyone. */
const SENT: readonly SubjectType[] = ["newsletter", "coldEmail", "sequence", "productEmail", "pressRelease", "page", "deck", "proposal", "onePager", "support", "brandVoice", "application", "cv", "message", "invitation"];
export const takesBlanks = (type: string | undefined) => (SENT as readonly (string | undefined)[]).includes(type);
/** Someone to try a text on. */
const ANYONE = { id: "anyone", name: "Ann Lee", occupation: "", country: "" } as Persona;
/** Whether a reader gets other words than the ones typed, so each needs a copy of their own. */
export const varies = (text: string | undefined | null, html = false) => { const t = text ?? ""; return blanksIn(html ? tidy(t) : t).length > 0 || fill(t, ANYONE, { html }) !== t; };
/** The blanks of a text that still need words only the sender has. */
export const unfilled = (text: string | undefined, fills: Fills | undefined, sender?: string): string[] => missing(blanksIn(text), fills, sender).map((b) => b.raw);
export const missing = (blanks: Blank[], fills: Fills | undefined, sender?: string): Blank[] => (fills?.off ? [] : blanks.filter((b) => (b.kind === "own" || (b.kind === "sender" && !sender?.trim())) && b.fallback === null && !fills?.each?.[b.raw] && fills?.all?.[b.raw] === undefined));
/** What a reader is told of their work when the test names their company, or nothing. */
export function workplace(setup: Pick<Setup, "fills">, p: Persona): string {
  if (setup.fills?.off || !setup.fills?.found?.some((b) => b.kind === "company")) return "";
  return `\n- Company: ${p.work?.level === "owner" ? `Your business is called ${companyOf(p)}.` : `The company you work for is called ${companyOf(p)}.`}`;
}
/** Whether a test names the reader's company, so that they are told where they work. */
export const usesCompany = (texts: (string | undefined)[]) => texts.some((t) => blanksIn(t).some((b) => b.kind === "company"));

const START = ["Pellow", "Tams", "Quill", "Bram", "Marl", "Ister", "Cobble", "Wynd", "Thorn", "Hazel", "Larch", "Orrin"], END = ["wick", "ley", "mere", "stead", "croft", "bury", "holme", "by"];
const TRADE: [RegExp, string][] = [[/software|tech|data|it\b/, "Software"], [/retail|shop|commerce/, "Stores"], [/health|medic|care|pharma/, "Health"], [/construct|build|roof|property|real estate/, "Building"], [/food|restaurant|hospitality|hotel/, "Kitchens"], [/financ|bank|insur|account/, "Finance"], [/school|educat|universit/, "Learning"], [/manufactur|engineer|industr/, "Works"], [/market|media|design|agency|advert/, "Studio"], [/logist|transport|travel/, "Transport"]];
/** A made-up company for a reader, always the same one. No real company is ever named. */
export function companyOf(p: Pick<Persona, "id" | "work">): string {
  const n = fnv1a(`company:${p.id}`), trade = TRADE.find(([r]) => r.test((p.work?.industry ?? "").toLowerCase()))?.[1] ?? ["Group", "& Co", "Partners"][n % 3]!;
  return `${START[(n >>> 8) % START.length]}${END[(n >>> 16) % END.length]} ${trade}`;
}
function valueOf(b: Blank, p: Persona, fills: Fills | undefined, sender: string | undefined): string {
  const [first = "", ...others] = p.name.trim().split(/\s+/), theirs = sender?.trim() || undefined;
  const known: Record<Exclude<BlankKind, "own">, string | undefined> = { name: p.name.trim(), first, last: others.at(-1), company: companyOf(p), job: p.occupation, city: p.life?.region || undefined, country: p.country, industry: p.work?.industry, sender: /first|fname|given/i.test(b.raw) ? theirs?.split(/\s+/)[0] : /last|lname|surname|family/i.test(b.raw) ? theirs?.split(/\s+/).slice(1).at(-1) ?? "" : theirs };
  const typed = fills?.each?.[b.raw]?.[p.id] ?? fills?.all?.[b.raw], own = b.kind === "own" ? typed : (known[b.kind] ?? (b.kind === "sender" ? typed : undefined));
  // Someone whose town isn't known still lives in a country. What only the sender knows stays a blank until someone writes it: an empty place would read as a mistake in the text.
  return own ?? b.fallback ?? (b.kind === "city" ? p.country : (b.kind === "own" || b.kind === "sender") && !fills?.each?.[b.raw] ? b.raw : "");
}
/** What a sending tool puts in for itself. Null when it isn't one of those. */
function byTool(raw: string, url: boolean, p: Persona): string | null {
  const key = letters(raw.replace(/\|.*/s, (rest) => (raw.startsWith("*|") ? rest : "")));
  if (/year/.test(key)) return String(new Date().getFullYear());
  if (/unsub|optout/.test(key)) return url ? "https://example.com/unsubscribe" : "Unsubscribe";
  if (/preference|updateprofile/.test(key)) return url ? "https://example.com/preferences" : "Update your preferences";
  if (/viewin|webversion|browser|archive/.test(key)) return url ? "https://example.com/view" : "View in your browser";
  if (/email(address)?$/.test(key)) return `${letters(p.name.split(/\s+/)[0] ?? "") || "reader"}@example.com`;
  return /address$/.test(key) ? "100 Main Street" : null;
}
/** The marks of a condition in Liquid and in Handlebars: its beginning, what stands in the other case, and its end. */
const LIQUID = /\{%-?\s*(?:(if)\b[^%]*|(els(?:e|if))\b[^%]*|endif\s*-?)%\}/gi, BARS = /\{\{\s*(?:(#if)\b[^{}]*|(else)\b[^{}]*|\/if\s*)\}\}/gi;
/** What stands in the text when every condition is met. Read from mark to mark: one that never ends stays as it is. */
function met(text: string, marks: RegExp): string {
  let out = "", from = 0, open: { at: number; says: number; until: number } | null = null;
  for (const m of text.matchAll(marks)) {
    const after = m.index + m[0].length;
    if (m[1]) open ??= { at: m.index, says: after, until: -1 };
    else if (open && m[2]) { if (open.until < 0) open.until = m.index; }
    else if (open) { out += text.slice(from, open.at) + text.slice(open.says, open.until < 0 ? m.index : open.until); from = after; open = null; }
  }
  return out + text.slice(from);
}
/** Conditions of the usual tools, read as if they were met, and Instantly's {{RANDOM | a | b}} as the choice it is. */
const settled = (t: string) => met(met(t, LIQUID), BARS)
  .replace(/\{%-?\s*unsubscribe[^%]*%\}|<%\s*(?=[\w.]*unsubscribe)[\w.]+\s*%>/gi, "{{unsubscribe}}")
  .replace(/\{\{\s*RANDOM\s*\|([^{}\n]{1,800})\}\}/gi, (_raw, all: string) => `{${all.split("|").map((x) => x.trim()).join("|")}}`);
const escaped = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
type How = { fills?: Fills; /** The name of whoever sends it. */ sender?: string; /** What the text is, which says whose its names are. */ type?: SubjectType };
/** One of several greetings for this reader. */
const spun = (text: string, p: Persona) => text.replace(SPIN, (raw, inside: string) => { const all = inside.split("|"); return KNOWN.some(([, r]) => r.test(letters(all[0]!))) ? `{{${inside}}}` /* {first_name|there} is a blank with a fallback */ : all[fnv1a(`${p.id}:${raw}`) % all.length]!; });
/** A stretch of a text as one reader gets it. `blank` is what it was filled in for, and `open` says that nobody has words for it yet. */
export type FilledPiece = { text: string; blank?: Blank; open?: true };
/** The text as this reader gets it, in pieces. `url` when it is an address. */
function filling(text: string, p: Persona, o: How, url = false, around?: Around): FilledPiece[] {
  const out: FilledPiece[] = [];
  let at = 0;
  for (const m of text.matchAll(MARKS)) {
    const raw = m[0], b = read(m, text, o.type, around);
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    at = m.index + raw.length;
    const said = b ? valueOf(b, p, o.fills, o.sender) : (/^\[|^\{[^{]|^«[^_]*$/.test(raw) ? null : byTool(raw, url, p)) ?? raw;
    out.push({ text: said, ...(b ? { blank: b, ...(said === raw ? { open: true as const } : {}) } : {}) });
  }
  return at < text.length ? [...out, { text: text.slice(at) }] : out;
}
/** For a page that shows what was filled in: a plain text in pieces. */
export const filledIn = (text: string, p: Persona, o: How = {}): FilledPiece[] => (o.fills?.off ? [{ text }] : filling(spun(settled(text), p), p, o));
/** Fills a file in, whose paragraphs come one after the other. Each is read where it stands among the others, so that the name under "Kind regards" is known for the sender's. */
export function filler(whole: string, p: Persona, how: () => How): (text: string) => string {
  const lines = `\n${whole}\n`;
  let on = 0;
  return (text) => {
    const next = text ? lines.indexOf(`\n${text}\n`, on) : -1, at = next < 0 && text ? lines.indexOf(`\n${text}\n`) : next, o = how(), ready = settled(text), said = spun(ready, p);
    if (at >= 0) on = at + text.length;
    // Greetings to choose from move everything after them, so such a paragraph is read by itself.
    return o.fills?.off || !text ? text : filling(said, p, o, false, at < 0 || said !== text ? undefined : { whole: lines, at: at + 1 }).map((x) => x.text).join("");
  };
}
/** What begins a part of a page nobody reads, and a tag or text. */
const UNREAD = /<(style|script|title)\b|<!--/iy, PIECE = /<\/?[a-z][^<>"']*(?:"[^"]*"[^<>"']*|'[^']*'[^<>"']*)*>|[^<]+|</iy;
/** A page in pieces: parts nobody reads, tags and text. The end of a part that has none is looked for once. */
function pieces(html: string): string[] {
  const never = new Set<string>(), out: string[] = [];
  for (let at = 0; at < html.length;) {
    UNREAD.lastIndex = PIECE.lastIndex = at;
    const open = UNREAD.exec(html), name = open ? (open[1]?.toLowerCase() ?? "--") : "";
    let end = 0;
    if (open && !never.has(name)) { const close = open[1] ? new RegExp(`</${name}\\s*>`, "gi") : /-->/g; close.lastIndex = at + open[0].length; if (close.test(html)) end = close.lastIndex; else never.add(name); }
    if (!end) { PIECE.exec(html); end = PIECE.lastIndex; }
    out.push(html.slice(at, end));
    at = end;
  }
  return out;
}
/** Editors put tags and hard spaces inside braces. They are taken out when what is left is still whole. */
const tidy = (html: string) => html.replace(/\{\{((?:[^{}<>]|<\/?[a-z][^<>{}]*>){1,300})\}\}/gi, (raw, inside: string) => {
  const opened = inside.match(/<[a-z][^<>]*>/gi)?.length ?? 0, closed = inside.match(/<\/[a-z][^<>]*>/gi)?.length ?? 0;
  return opened === closed ? `{{${inside.replace(/<[^<>]*>/g, "").replace(/&nbsp;|\u00a0/g, " ").trim()}}}` : raw;
});
/** Tags that end a line. */
const LINES = /^<\/?(?:p|div|br|tr|li|ul|ol|table|h[1-6]|hr|section|article|header|footer|blockquote)\b/i;
const code = (piece: string) => /^<(style|script|title)\b|^<!--/i.test(piece), piecesOf = (html: string): string[] => pieces(tidy(settled(html)));
/** A page as lines of words, since a letter's end and the name under it stand in different tags. `at` is where each piece begins there. */
function linesOf(pieces: readonly string[]): { whole: string; at: number[] } {
  let whole = "";
  const at = pieces.map((x) => { const from = whole.length; whole += code(x) ? "" : x.startsWith("<") ? (LINES.test(x) ? "\n" : "") : x.replace(/\n/g, " "); return from; });
  return { whole, at };
}
export const htmlWords = (html: string): string => linesOf(piecesOf(html)).whole;
/**
 * A text with its blanks filled in for one reader. With `html`, only words and the values of attributes are touched, and what goes in is escaped,
 * so nobody's name can become part of the page's code. In a link it is encoded.
 */
export function fill(text: string, p: Persona, { html, ...o }: How & { html?: boolean } = {}): string {
  if (o.fills?.off || !text) return text;
  if (!html) return filledIn(text, p, o).map((x) => x.text).join("");
  const say = (t: string, as: (v: string) => string, url = false, around?: Around) => filling(t, p, o, url, around).map((x) => (x.blank && !x.open ? as(x.text) : x.text)).join("");
  const all = piecesOf(text).map((x) => (x.startsWith("<") ? x : spun(x, p))), { whole, at } = linesOf(all);
  return all.map((piece, n) => {
    if (code(piece)) return piece;
    if (!piece.startsWith("<")) return say(piece, escaped, false, { whole, at: at[n]! });
    return piece.replace(/(?<![\w-])([\w-]+)(\s*=\s*)("[^"]*"|'[^']*')/g, (_, name: string, eq: string, value: string) => `${name}${eq}${say(spun(value, p), /^(href|src|action|srcset|background)$/i.test(name) ? encodeURIComponent : escaped, /^(href|action)$/i.test(name))}`);
  }).join("");
}
/** A name that isn't one person's: a role, a team or nobody in particular. */
const NOBODY = /^(you|me|us|all|team|the|info|hello|hi|support|sales|admin|office|contact|customer|subscriber|friend|reader|recipients?|undisclosed)$/i;
/**
 * An email that was sent to one person, such as an .eml or one from Gmail, with that person's name turned into a blank, so each reader is addressed by their own.
 * `to` is the name it was sent to. With `html`, only words are touched.
 */
export function readdress(text: string, to: string | undefined, html = false): string {
  const names = (to ?? "").trim().split(/\s+/), [first = ""] = names;
  if (first.length < 3 || names.length > 4 || names.some((n) => NOBODY.test(n) || !/^\p{Lu}[\p{L}'’.-]*$/u.test(n))) return text;
  const safe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), whole = (t: string) => new RegExp(`(?<![\\p{L}\\p{N}@.])${safe(t)}(?![\\p{L}\\p{N}@])`, "gu");
  const swap = (t: string) => (names.length > 1 ? t.replace(whole(names.join(" ")), "{{full_name}}") : t).replace(whole(first), "{{first_name}}");
  return html ? pieces(text).map((piece) => (piece.startsWith("<") ? piece : swap(piece))).join("") : swap(text);
}
