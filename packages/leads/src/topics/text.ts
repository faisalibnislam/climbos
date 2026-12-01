// What a company is judged by when climbOS groups companies by topic
// (docs/mac-architecture-plan.md stage 2c item 12): the words it uses about
// itself (category, registry industry, summary, its site's own text). e5's
// guessed industries are left out and the site title keeps the name: both
// measured worse in the quality gate. Browser-safe: no Node modules.

/** The company fields topic text is built from (all already stored on companies). */
export type TopicSource = {
  /** Taken out of the text when given (withoutName). The job doesn't pass it: names like "Acme Dental" help more than they hurt (quality gate). */
  name?: string | null;
  category?: string | null;
  /** Registry industry (companies.facts.industry.value). */
  industry?: string | null;
  /** e5's top industries from enrichment. Not passed by the job: they lowered similar-company precision (quality gate). */
  industries?: readonly string[] | null;
  /** Qwen's one-line summary (companies.enrichment.summary.value). */
  summary?: string | null;
  /** The site's title, description and about text (companies.enrichment.site_text.value). */
  siteText?: string | null;
};

/** Fewer description words than this and a company isn't grouped (a bare category says too little). */
export const MIN_TOPIC_WORDS = 4;
/** e5-small reads 256 tokens at most here; ~1,000 characters is about that. */
export const MAX_TOPIC_CHARS = 1000;
/** Which model and text recipe made a vector: a change re-embeds every company. */
export const TOPIC_EMBED_VERSION = "e5-small:v1";

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** The text e5 reads for a company, or null when there's too little to say what it does. */
export function companyTopicText(c: TopicSource): string | null {
  const parts: string[] = [];
  const seen = new Set<string>();
  const add = (s: string | null | undefined) => {
    const t = squash(s ?? "");
    if (!t || seen.has(t.toLowerCase())) return;
    seen.add(t.toLowerCase());
    parts.push(t);
  };
  add(c.category);
  add(c.industry);
  for (const i of c.industries?.slice(0, 2) ?? []) add(i);
  add(c.summary);
  add(c.siteText);
  const text = withoutName(parts.join(". "), c.name).slice(0, MAX_TOPIC_CHARS);
  return wordCount(text) >= MIN_TOPIC_WORDS ? text : null;
}

const LEGAL = /\b(ltd|limited|inc|llc|llp|plc|gmbh|ag|sa|sas|sarl|srl|spa|bv|nv|oy|ab|as|aps|co|corp|corporation|company|group)\.?$/i;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\const WORD = /");

/** The text without the company's name (with or without its legal form), and without the separators left behind. */
export function withoutName(text: string, name: string | null | undefined): string {
  const full = squash(name ?? "");
  if (full.length < 3) return text;
  const short = squash(full.replace(LEGAL, ""));
  let out = text;
  for (const n of [full, short]) if (n.length >= 3) out = out.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escape(n)}(?=$|[^\\p{L}\\p{N}])`, "giu"), "$1");
  return squash(out.replace(/\s*[|·–—-]\s*(?=[|·–—-]|\.|$)/g, "").replace(/^[\s|·–—:.,-]+/, "").replace(/(\.\s*){2,}/g, ". "));
}

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
const wordCount = (s: string) => (s.match(WORD) ?? []).length;

/** e5's prefix for symmetric tasks (clustering, similarity): "query: " on both sides. */
export const topicQuery = (text: string) => `query: ${text}`;

/** A short stable hash of the text and recipe (FNV-1a, two lanes): unchanged text isn't embedded again. */
export function topicTextHash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  const s = `${TOPIC_EMBED_VERSION}\n${text}`;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
    b ^= b >>> 15;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

// Words that say nothing about what a company does, in the languages climbOS
// sees most (English, German, French, Spanish, Italian, Dutch, Portuguese and
// the Nordic languages), plus website boilerplate and legal forms.
const STOP = new Set(
  `a about above after again all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its itself just let me more most my no nor not now of off on once only or other our ours out over own same she should so some such than that the their theirs them then there these they this those through to too under until up us very was we were what when where which while who whom why will with would you your yours
  welcome home homepage page website site menu skip content main contact about read learn find discover explore click here view see get more cookie cookies privacy policy terms conditions copyright rights reserved login sign subscribe newsletter follow blog news faq search
  company companies business businesses group ltd limited inc llc llp plc gmbh ag sa sas sarl srl spa bv nv oy ab as aps kg co corp corporation holding holdings team people years year since established founded leading best top quality new world one two first
  service services solution solutions provide provides providing offer offers offering help helps helping work working make makes based way ways need needs today every customers clients customer client
  der die das und ist im in den dem des ein eine einer eines mit von zu zum zur für auf aus bei nach über unter wir sie ihr ihre unser unsere uns sich auch oder als wie wird werden sind hat haben nicht noch nur mehr kontakt startseite impressum datenschutz unternehmen leistungen
  le la les un une des du de et en au aux pour par sur dans avec est sont nous vous notre nos votre vos ce cette ces qui que plus pas accueil entreprise société mentions légales
  el los las una unos unas del al y en con por para es son su sus nuestro nuestra nuestros nuestras que más como inicio empresa contacto aviso
  il lo gli le di da con per su tra fra è sono nostro nostra nostri nostre che più chi siamo azienda contatti
  het een en van voor met op aan bij uit naar zijn wij ons onze die dat niet ook meer bedrijf over
  o os um uma uns umas do da dos das em no na nos nas com por para é são nosso nossa nossos nossas que mais empresa sobre
  och att det som för med på av till är vi oss vår våra den ett en om og til med av er vi oss vår vårt den det ett en for på som ikke ja
  har have vores jeres din dine ditt dit deres kunder kunde alle eller mere også kan skal vil blir blev hos inom samt
  todos todas tus tu más sus ofrecemos somos tua tuo tuoi tue tutti tutte nostra offriamo siamo
  unserer unseren unserem unserer ihren ihrer ihnen bietet bieten sowie seit jahren votre vos notre nos seu sua seus suas
  using use used easy simple strong trusted partner based`.split(/\s+/).filter(Boolean),
);

/** A company's description words for naming groups: lower case, 3+ letters, no stop words or numbers. */
export function topicTokens(text: string): string[] {
  const out: string[] = [];
  for (const m of text.normalize("NFKC").toLowerCase().matchAll(WORD)) {
    const w = m[0].replace(/['’]s$/, "").replace(/^[-'’]+|[-'’]+$/g, "");
    if (w.length < 3 || /^\p{N}+$/u.test(w) || STOP.has(w)) continue;
    out.push(w);
  }
  return out;
}

/** The main language of a text, from its commonest small words (enough to centre vectors per language). */
const LANG_WORDS: Record<string, readonly string[]> = {
  en: ["the", "and", "with", "our", "for", "you", "your", "are"],
  de: ["und", "der", "die", "das", "mit", "für", "wir", "sie"],
  fr: ["les", "des", "et", "pour", "avec", "nous", "vous", "une"],
  es: ["los", "las", "para", "con", "una", "nuestro", "que", "del"],
  it: ["il", "della", "per", "con", "che", "una", "sono", "nostri"],
  nl: ["het", "een", "van", "voor", "met", "onze", "wij", "zijn"],
  pt: ["os", "para", "com", "uma", "nossa", "que", "dos", "são"],
  sv: ["och", "att", "för", "med", "som", "är", "vi", "till"],
  da: ["og", "til", "med", "vi", "som", "har", "det", "af"],
  fi: ["ja", "on", "ovat", "että", "kanssa", "meidän", "tai", "myös"],
};
export function textLanguage(text: string): string {
  const words = text.toLowerCase().split(/[^\p{L}]+/u);
  let best = "en";
  let most = 0;
  for (const [lang, list] of Object.entries(LANG_WORDS)) {
    let n = 0;
    for (const w of words) if (list.includes(w)) n++;
    if (n > most) (most = n), (best = lang);
  }
  return best;
}

/** A word's crude stem for comparing a label with terms ("dentists" ~ "dental" ~ "dentistry": first 5 letters). */
export const stemOf = (w: string) => w.toLowerCase().slice(0, 5);
