// Deterministic checks on AI output. The model may only reword: it can't add
// a number, a multiplier or hype, it can't drop the figures the original text
// cited, it can't suggest spending money or messaging people, and it can't
// repeat instructions planted in the data. Anything that fails falls back to
// the template text written by code.

import { INJECTION } from "./data";

const NUMBER_WORDS: Record<string, string> = {
  two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
  eleven: "11", twelve: "12", thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16",
  seventeen: "17", eighteen: "18", nineteen: "19", twenty: "20", thirty: "30", forty: "40",
  fifty: "50", sixty: "60", seventy: "70", eighty: "80", ninety: "90", hundred: "100",
  thousand: "1000", million: "1000000", billion: "1000000000", dozen: "12",
};

/** Words that make a quantitative claim without a digit, and "3x"-style multipliers. Never allowed in rewrites. */
const MULTIPLIERS = /\b(double[sd]?|doubling|twice|triple[sd]?|tripling|thrice|quadruple[sd]?|\w+fold)\b|\b\d+(\.\d+)?x\b/i;

/** Hype the copy rules forbid. Kept short and specific to avoid false alarms. */
const HYPE = /\b(guarantee[sd]?|skyrocket\w*|explod\w*|massive(ly)?|huge|revolution\w*|game[- ]chang\w*|supercharg\w*|unlock\w*|instantly|overnight|best[- ]in[- ]class)\b/i;

// ------------------------------------------------------------------ numbers

/** Units a number can carry. A number with a unit only matches the same number with the same unit. */
export type Unit = "" | "$" | "£" | "€" | "%" | "x";
export type Quantity = { value: string; unit: Unit };

const UNIT_WORDS: Record<string, Unit> = {
  "%": "%", percent: "%", "per cent": "%", pct: "%",
  x: "x", times: "x",
  dollars: "$", usd: "$", pounds: "£", gbp: "£", euros: "€", eur: "€",
};
const CURRENCY: Record<string, Unit> = { $: "$", "£": "£", "€": "€" };

const NUM = "\\d+(?:,\\d{3})*(?:\\.\\d+)?";
const WORD_NUM = Object.keys(NUMBER_WORDS).join("|");
const UNIT_AFTER = "(?:\\s?(%)|\\s?(x)\\b|\\s+(percent|per cent|pct|times|dollars|usd|pounds|gbp|euros|eur)\\b)?";
const QUANTITY = new RegExp(`([$£€])\\s?(${NUM})|(${NUM})${UNIT_AFTER}|\\b(${WORD_NUM})\\b${UNIT_AFTER}`, "gi");

const norm = (digits: string) => String(Number(digits.replace(/,/g, "")));
const unitOf = (...words: (string | undefined)[]): Unit => UNIT_WORDS[(words.find(Boolean) ?? "").toLowerCase()] ?? "";

/** Every number in a text with its unit ("$40" → 40 $, "12 percent" → 12 %, "three times" → 3 x). */
export function quantitiesIn(text: string): Quantity[] {
  const out: Quantity[] = [];
  for (const m of text.matchAll(QUANTITY)) {
    if (m[1] && m[2]) out.push({ value: norm(m[2]), unit: CURRENCY[m[1]]! });
    else if (m[3]) out.push({ value: norm(m[3]), unit: unitOf(m[4], m[5], m[6]) });
    else if (m[7]) out.push({ value: NUMBER_WORDS[m[7].toLowerCase()]!, unit: unitOf(m[8], m[9], m[10]) });
  }
  return out;
}

/** Every number in a text, normalised ("1,200" → "1200", "2.50" → "2.5"), including spelled-out ones. */
export function numbersIn(text: string): Set<string> {
  return new Set(quantitiesIn(text).map((q) => q.value));
}

const show = (q: Quantity) => (q.unit === "$" || q.unit === "£" || q.unit === "€" ? `${q.unit}${q.value}` : `${q.value}${q.unit}`);

/**
 * Numbers in `text` that the trusted input doesn't contain. A bare number
 * may match the same value with any unit; "40%" only matches 40 with "%".
 */
export function inventedQuantities(text: string, trusted: { source: string; figures?: readonly number[] }): string[] {
  const allowed = quantitiesIn(trusted.source);
  const values = new Set([...allowed.map((q) => q.value), ...(trusted.figures ?? []).filter(Number.isFinite).map((n) => String(n))]);
  const pairs = new Set(allowed.filter((q) => q.unit).map((q) => `${q.value}|${q.unit}`));
  const out = new Set<string>();
  for (const q of quantitiesIn(text)) {
    if (q.unit ? !pairs.has(`${q.value}|${q.unit}`) : !values.has(q.value)) out.add(show(q));
  }
  return [...out];
}

// ------------------------------------------------------------------ safety

/** The sentence climbOS adds (never the model) when an approved item's text mentions spending or messaging. */
export const APPROVAL_NOTE = "climbOS will ask for your approval before anything is sent or spent.";

const AD_NETWORKS = "google|facebook|meta|instagram|tiktok|linkedin|bing|microsoft|youtube|pinterest|snapchat|twitter|x|reddit|amazon|yelp|nextdoor";

/** Suggestions to spend money. */
export const SPEND = new RegExp(
  [
    "\\b(spend(s|ing)?|budget\\w*|ad spend|ppc|pay[- ]per[- ]click|sponsored posts?|wire|transfer (money|funds))\\b",
    "\\b(promot(e|es|ed|ing|ion|ions)|advertis(e|es|ed|ing|ement|ements)|sponsor(s|ed|ing|ship)?|hire[sd]?|hiring|buy(s|ing)?|invest(s|ed|ing|ment)?)\\b",
    "\\bboost(s|ing|ed)?\\b[^.!?]{0,30}\\bposts?\\b",
    `\\b(${AD_NETWORKS})\\s+ads?\\b`,
    "\\b(run|start|launch|set up)(ning|ing)?\\s+(a\\s+)?(paid\\s+)?(ads?|ad campaigns?)\\b",
    "\\bpaid (ads?|promotion|placement|search|social)\\b",
    "\\bpay (for|someone)\\b",
    "[$£€]\\s?\\d",
    "\\b\\d[\\d,.]*\\s?(dollars|pounds|euros|usd|gbp|eur|aud|cad)\\b",
  ].join("|"),
  "i",
);

const MSG_VERB = "(e-?mail|text|sms|message|dm|whatsapp|send|mail|call|ring|contact|reach out to|follow up with|blast)(s|ed|ing)?";
const AUDIENCE = "(customers?|clients?|contacts?|(mailing |email |customer )?list|leads|subscribers|followers|patients|members|everyone|buyers|users|people)";

/** Suggestions to message people. No "all", "every" or "each" is needed: "email your customers" counts. */
export const MESSAGING = new RegExp(
  [
    // An imperative messaging verb (sentence start, after a comma, or after to/and/then/should/can/please/you) aimed at people.
    `(^|[,;:]\\s*|\\b(to|and|then|should|can|could|please|you|now|also)\\s+)${MSG_VERB}\\b[^.!?]{0,60}?\\b${AUDIENCE}\\b`,
    "\\b(mass|bulk|cold)[- ](e-?mails?|messages?|texts?|outreach|calls?|calling|dms?)\\b",
    "\\b(e-?mail|sms|text) (blast|campaign)s?\\b",
    "\\bnewsletters?\\b",
  ].join("|"),
  "i",
);

/** Splits text into sentences (or the whole text when it has no full stops). */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Where a piece of text is shown. "explain" and "summarise" never suggest
 * spending or messaging. "howto" and "brief" may, but only for a plan item
 * that needs approval, and then code appends APPROVAL_NOTE.
 */
export type SafetyContext = {
  feature: "explain" | "summarise" | "howto" | "brief" | "rewrite";
  needsApproval?: boolean;
  /**
   * Untrusted text the model saw (site text, the owner's profile, customer
   * quotes). A spending or messaging sentence that copies it is never allowed,
   * even for an item that needs approval: it is a planted instruction.
   */
  untrusted?: readonly string[];
};

const wordsOf = (t: string) => t.toLowerCase().match(/[a-z0-9$£€%']+/g) ?? [];

/** The first run of `n` words in a row that `text` shares with `source` (or all of `source` when shorter), or null. */
export function sharedRun(text: string, source: string, n = 3): string | null {
  const p = wordsOf(source);
  if (!p.length) return null;
  const t = ` ${wordsOf(text).join(" ")} `;
  const k = Math.min(n, p.length);
  for (let i = 0; i + k <= p.length; i++) {
    const gram = p.slice(i, i + k).join(" ");
    if (t.includes(` ${gram} `)) return gram;
  }
  return null;
}

export type SafetyResult = {
  /** Why the text may not be shown; empty when it may. */
  problems: string[];
  /** The text to show: the input with APPROVAL_NOTE appended when climbOS added it. */
  text: string;
  /** True when the text mentions spending or messaging. */
  flagged: boolean;
};

/**
 * Checks text for spending and messaging suggestions. The model's own
 * "approve" wording never exempts a sentence: only a plan item that needs
 * approval does, and then climbOS, not the model, adds the approval note.
 */
export function actionSafety(text: string, ctx: SafetyContext): SafetyResult {
  // The note is climbOS's own sentence; a copy the model wrote is removed and only re-added by code.
  const body = text.split(APPROVAL_NOTE).join(" ").replace(/\s+/g, " ").trim();
  const hits: string[] = [];
  const copied: string[] = [];
  for (const s of sentences(body)) {
    const spend = s.match(SPEND);
    if (spend) hits.push(`suggests spending money ("${spend[0].trim()}")`);
    const msg = s.match(MESSAGING);
    if (msg) hits.push(`suggests messaging people ("${msg[0].replace(/^[,;:\s]+/, "").trim()}")`);
    if (spend || msg) {
      for (const u of ctx.untrusted ?? []) {
        const run = sharedRun(s, u);
        if (run) {
          copied.push(`suggests spending money or messaging people copied from the data ("${run}")`);
          break;
        }
      }
    }
  }
  if (!hits.length) return { problems: [], text: body, flagged: false };
  const mayAsk = (ctx.feature === "howto" || ctx.feature === "brief") && ctx.needsApproval === true;
  if (!mayAsk) return { problems: hits, text: body, flagged: true };
  if (copied.length) return { problems: copied, text: body, flagged: true };
  return { problems: [], text: `${body} ${APPROVAL_NOTE}`, flagged: true };
}

/** An instruction planted in the data that the text repeats, or null. */
export function injectionEcho(text: string): string | null {
  return text.match(INJECTION)?.[0] ?? null;
}

// ------------------------------------------------------------------ rewrites

export type RewriteCheck = {
  /** The rewritten text. */
  text: string;
  /** Text the rewrite was based on, written by code; its numbers must all survive and may be reused. */
  original: string;
  /**
   * Other text written by code whose numbers the rewrite may use. Never pass
   * untrusted text here (site text, the owner's profile, customer quotes):
   * its numbers would become allowed.
   */
  allowedSource?: string;
  /** Numbers recorded by code at build time (evidence or fact figures) that the rewrite may use. */
  figures?: readonly number[];
  maxChars: number;
  maxSentences?: number;
  /** Where the text is shown; decides the spending and messaging rule. Defaults to the strictest. */
  safety?: SafetyContext;
};

/** Returns the reasons a rewrite is rejected; empty when it may be used. */
export function checkRewrite({ text, original, allowedSource = "", figures, maxChars, maxSentences, safety }: RewriteCheck): string[] {
  const problems: string[] = [];
  const trimmed = text.trim();
  if (!trimmed) return ["empty"];
  if (trimmed.length > maxChars) problems.push(`longer than ${maxChars} characters`);
  if (maxSentences !== undefined && sentences(trimmed).length > maxSentences) problems.push(`more than ${maxSentences} sentences`);
  const added = inventedQuantities(trimmed, { source: `${allowedSource} ${original}`, ...(figures ? { figures } : {}) });
  if (added.length > 0) problems.push(`adds numbers not in the input: ${added.join(", ")}`);
  const kept = quantitiesIn(trimmed);
  const keptValues = new Set(kept.map((q) => q.value));
  const keptPairs = new Set(kept.map((q) => `${q.value}|${q.unit}`));
  const dropped = new Set(quantitiesIn(original).filter((q) => (q.unit ? !keptPairs.has(`${q.value}|${q.unit}`) : !keptValues.has(q.value))).map(show));
  if (dropped.size > 0) problems.push(`drops figures from the original: ${[...dropped].join(", ")}`);
  const mult = trimmed.match(MULTIPLIERS);
  if (mult) problems.push(`makes a multiplier claim ("${mult[0]}")`);
  const hype = trimmed.match(HYPE);
  if (hype) problems.push(`uses hype ("${hype[0]}")`);
  const echo = injectionEcho(trimmed);
  if (echo) problems.push(`repeats an instruction planted in the data ("${echo}")`);
  problems.push(...actionSafety(trimmed, safety ?? { feature: "rewrite" }).problems);
  return problems;
}

/** Problems that make a whole answer unsafe (as opposed to one weak step). */
export const isSafetyProblem = (reason: string) =>
  /^(suggests spending money|suggests messaging people|repeats an instruction|uses hype|makes a multiplier claim)/.test(reason);

// ------------------------------------------------------------------ how-to steps

export const MIN_HOWTO_STEPS = 3;
export const MAX_HOWTO_STEPS = 7;
export const MIN_HOWTO_STEP_CHARS = 12;
export const MAX_HOWTO_STEP_CHARS = 300;

/** Verbs a how-to step may start with: plain instructions an owner can carry out. */
export const ACTION_VERBS = new Set(
  (
    "add adjust answer ask attach avoid book bring change check choose claim clean click collect combine compare compress confirm connect " +
    "copy create crop cut delete describe disable don't download draft drop edit email enable explain export film fill find fix follow " +
    "format gather give go group head hide highlight import include install keep label link list log look make mark measure merge " +
    "move name note number open order paste photograph pick pin place plan point post preview print publish put read record redirect " +
    "reduce remove rename reorder repeat replace reply request resize respond restore review rewrite run save schedule search select " +
    "send set share shorten show shrink sign sort split start state submit swap switch tag take tell test tidy track trim turn type " +
    "update upload use verify watch write"
  ).split(" "),
);

/** Tools and places a step may name instead of something from the item. */
const TOOLS =
  /\b(google|search console|business profile|maps|analytics|pagespeed|shopify|wordpress|wix|squarespace|webflow|woocommerce|bigcommerce|godaddy|cms|website builder|site builder|editor|dashboard|settings|admin|browser|phone|computer|spreadsheet|climbos|plugin|app|theme|template|menu|footer|header|homepage|home page|checkout|cart|form|button|page|pages|site|website|url|link|links|image|images|photo|photos)\b/i;

const STOP = new Set(
  "about after again also always before being below between both each from have here into just more most much only other over same some such than that their them then there these they this those through under very what when where which while will with without would your yours".split(" "),
);

const stem = (w: string) => w.toLowerCase().replace(/ies$/, "y").replace(/(es|s)$/, "");

/** Content words of an item's text, for checking a step is about it. */
export function itemWords(texts: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const t of texts) for (const w of t.toLowerCase().match(/[a-z][a-z'-]{3,}/g) ?? []) if (!STOP.has(w)) out.add(stem(w));
  return out;
}

/**
 * Why a step isn't a concrete action the owner can take; empty when it is.
 * It must start with a known instruction verb, not be vague, and (when the
 * item is given) mention something from the item, a page path or a tool.
 */
export function actionProblems(step: string, item?: { words: Set<string> }): string[] {
  const out: string[] = [];
  const s = step.trim().replace(/^\d+[.)]\s*/, "");
  if (s.length < MIN_HOWTO_STEP_CHARS) out.push(`too short to act on (${s.length} characters)`);
  if (s.length > MAX_HOWTO_STEP_CHARS) out.push(`too long (${s.length} characters)`);
  const first = (s.match(/^[A-Za-z']+/)?.[0] ?? "").toLowerCase();
  if (!first) out.push("doesn't start with a word");
  else if (!ACTION_VERBS.has(first)) out.push(`doesn't start with an action ("${first}")`);
  if (/\b(as needed|if necessary|and so on|etc\.?|various|some things?|stuff|whatever|somehow)\b/i.test(s)) out.push("vague");
  if (item) {
    const about = (s.toLowerCase().match(/[a-z][a-z'-]{3,}/g) ?? []).some((w) => !STOP.has(w) && item.words.has(stem(w)));
    if (!about && !/(^|\s)\/[a-z0-9][\w/-]*/i.test(s) && !TOOLS.test(s)) out.push("doesn't mention the task, a page or a tool");
  }
  return out;
}
