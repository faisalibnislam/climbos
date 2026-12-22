// The job in a post's title, among all that employers put around it.
import { sumsIn } from "./pay.ts";

const MOST = 300, SUM = "\u0001";
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200d\ufe0f\u20e3]/gu;
const whole = (words: string, flags = "giu") => new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${words})(?![\p{L}\p{N}])`, flags);
const escaped = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** "m/w/d", "(H/F)", "all genders": who may apply, never what the job is. */
export const ANY_SEX = /[([（]?(?<![\p{L}\p{N}])(?:[mwfdhx](?: ?[/|] ?(?:[mwfdhxi]|div|\*)){1,3}|all genders|alle geschlechter)(?![\p{L}\p{N}])[)\]）]?/giu;
const BRACKETS = /[([{（【「［〔][^()[\]{}（）【】「」［］〔〕]*[)\]}）】」］〕]/g, UNCLOSED = /[([{（【「［〔].*$/;

/** Words that say how, when and where a job is done or that somebody is wanted for it. A part with nothing else in it isn't the job. */
const AROUND = whole(String.raw`now|we|are|we['’]re|is|hiring|recruiting|urgent(?:ly)?|immediate(?:ly)?|start(?:er|s|ing)?|new|wanted|needed|required|vacanc(?:y|ies)|jobs?|roles?|positions?|openings?|opportunit(?:y|ies)|apply|today|join|us|our|team|asap|full|part|time|permanent|temporary|temp|contract|fixed|term|casual|seasonal|shifts?|days?|nights?|evenings?|weekends?|hours?|flexible|remote(?:ly)?|hybrid|on-?site|wfh|work|from|home|office|based|no|experience|vollzeit|teilzeit|minijob|ab|sofort|dringend|gesucht|cdi|cdd|temps|plein|partiel|jornada|completa|parcial|voltijd|deeltijd|heltid|deltid|months?|weeks?|uur|and|or|the|an?|in|at|for|of|to|\d+`);
const REFERENCE = /(?<![\p{L}\p{N}])(?:(?:ref(?:erence)?|(?:job|vacancy|posting) ?(?:id|ref|no|number)|req(?:uisition)?(?: id)?|id|nr|no)[ .:#-]{0,3}[\p{L}]{0,5}[-/]?\d[\p{L}\d/-]*|#\d+)/giu;
const BENEFIT = String.raw`(?:up to|from|earn(?:ing)?|salary|pay|wages?|circa|ca?\.|basic|base|ote|on|at|plus|and|with|starting|bonus(?:es)?|commission|tips|benefits|neg(?:otiable)?|package|doe|doq|gross|net|pro rata|fte|a year|per hour)`;
const PAID = new RegExp(String.raw`(?:(?<!\p{L})${BENEFIT}[ ,;:+&/]*)*${SUM}(?:[ ,;:+&/]*${BENEFIT}(?!\p{L}))*`, "giu");
const LEFT = whole(String.raw`ote|doe|doq|p\/[hadwm]|(?:very )?(?:competitive|excellent|great|good|attractive|top) (?:salary|pay|rates?|benefits|package|wages?)`);
const STARTS = /^(?:(?:now|we(?:['’]re| are)|urgently) (?:hiring|recruiting|looking for|seeking)|hiring(?= an? )|looking for|(?:hiring|urgent|new|wanted|vacancy|job|apply now)(?= ?[!:]))(?: now)?[ !:]*(?:an? |for )?/iu;
const ENDS = /[ ,!-]+(?:immediate start(?:er)?|apply (?:now|today)|asap|urgent|wanted|needed|required|vacanc(?:y|ies)|jobs?|position|opening|hiring(?: (?:now|immediately))?|gesucht|gezocht|søkes|sökes)[ !]*$/iu;

const JOBS = String.raw`nurse|chef|cook|clerk|assistant|accountant|consultant|attendant|host|hostess|maid|intern|apprentice|trainee|head|lead|vp|chief|guard|agent|associate|rep|representative|analyst|architect|mechanic|pilot|coach|secretary|executive|operative|crew|staff|paralegal|principal|steward|concierge|nanny|au pair|scientist|researcher|specialist|therapist|dentist|webmaster|barrister|minister|(?:handy|sales|fore|door|sea|fisher|post|bar|crafts|trades|business)(?:man|woman|person|men|people)|barista|kok|koch|köchin|\p{L}+kraft|\p{L}+frau|\p{L}+mann|kellner(?:in)?|\p{L}{2,}erin|infirmi(?:er|ère)|\p{L}+euse|\p{L}+eur|\p{L}+ista|\p{L}+dora?`;
const NAMED = whole(JOBS, "iu"), ENDED = /(?<!\p{L})(\p{L}{2,}(?:er|or|ist|ian|eer))s?(?!\p{L})/giu;
/** Words that end like a job and aren't one. */
const OTHER = /^(?:\p{L}*(?:chester|cester|minster|tember|tober|vember|cember)|border|corner|centre|center|number|computer|customer|partner|quarter|character|consumer|member|weather|matter|letter|order|water|paper|power|summer|winter|easter|hannover|hanover|dover|exeter|denver|vancouver|ulster|münster|other|super|hyper|inter|better|under|over|after|never|ever|river|silver|leather|rather|together|larger|smaller|interior|exterior|senior|junior|major|minor|motor|floor|door|indoor|outdoor|colour|color|sector|labor|flavor|odor|harbor|windsor|twist|exist|list|assist|first|italian|asian|indian|christian|persian|russian|australian|canadian)$/iu;
/** Whether a text names a job, as far as its words can tell. */
export const looksLikeJob = (text: string): boolean => NAMED.test(text) || [...text.matchAll(ENDED)].some((m) => !OTHER.test(m[1]!));

const LEVEL = /^(?:trainee|apprentice|intern|graduate|head|lead|chief|assistant)$/i;
const LEGAL = /[\s,]+(?:ltd|limited|inc|llc|llp|plc|gmbh|ag|bv|b\.v\.|sa|sarl|srl|co|corp|company|group|& co)\.?$/iu;
const coreOf = (company: string) => { let c = company.trim(); while (LEGAL.test(c)) c = c.replace(LEGAL, ""); return c; };
const listOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const trimmed = (t: string) => t.replace(/\s+/g, " ").replace(/^[\s,.:;/&!*?"“”'~–—|-]+|[\s,.:;/&!*?"“”'~–—|-]+$/g, "");

/**
 * The job a title names, without its pay, its company, its place, emoji, brackets and what was put around it. A part of the title that says only that somebody
 * is wanted, when, how or where is passed over. Empty when nothing is left, or when two parts are and neither can be told to be the job.
 */
export function jobIn(title: string, company = "", place = ""): string {
  const core = coreOf(company), own = new Set(listOf(company)), here = place.split(/[,;/]/).map((p) => p.trim()).filter(Boolean), there = new Set(listOf(place));
  let text = title.slice(0, MOST).replace(/\s+/g, " ").replace(ANY_SEX, " ").replace(BRACKETS, " ").replace(UNCLOSED, " ").replace(EMOJI, " ").replace(/^ *\d+ ?x /i, "");
  for (const s of sumsIn(text).reverse()) text = `${text.slice(0, s.at)}${SUM}${text.slice(s.end)}`;
  text = text.replace(PAID, " ").replace(LEFT, " ").replace(REFERENCE, " ").replace(/\s*,(?:\s*,)+/g, ",");
  if (core) text = text.replace(new RegExp(String.raw`(?: (?:at|for|with|bei|chez)| ?@) ?(?:${escaped(company.trim())}|${escaped(core)})(?!\p{L})`, "giu"), " ");
  const end = here.length ? new RegExp(String.raw`(?:,| in| near) ?(?:${here.map(escaped).join("|")})$`, "iu") : null;
  const parts = text.split(/ [-–—]+ ?|[–—]|[|｜•·»]| ?\/\/ ?|[:：](?: |$)|：|(?<=\p{L}{3})- (?!and |or |und |& )/u).flatMap((part) => {
    let said = trimmed(part.replace(STARTS, "")), was = "";
    while (said !== was) { was = said; said = trimmed((end ? said.replace(end, "") : said).replace(ENDS, "")); }
    const words = listOf(said);
    if (!/\p{L}/u.test(said.replace(AROUND, " ")) || words.every((w) => there.has(w))) return [];
    return said.toLowerCase() === core.toLowerCase() || (words.every((w) => own.has(w)) && !looksLikeJob(said)) ? [] : [said];
  });
  // "Trainee – Quantity surveyor" says the level first.
  const jobs = parts.filter(looksLikeJob);
  return parts.length === 1 ? parts[0]! : jobs.find((p) => !LEVEL.test(p)) ?? jobs[0] ?? "";
}

/** Words that say which kind of job it is, and that many companies are named after: a night nurse at Night Care is no nurse of just any kind. */
const KIND_OF_JOB = whole(String.raw`night|day|evening|weekend|care|home|health|healthcare|medical|clinical|dental|nursing|pharmacy|veterinary|animal|dog|pet|child|childcare|family|youth|community|social|support|school|nursery|kitchen|pastry|bakery|bread|coffee|food|restaurant|bar|hotel|house|room|laundry|cleaning|garden|farm|warehouse|factory|production|assembly|machine|quality|delivery|parcel|van|truck|bus|taxi|train|transport|logistics|store|shop|retail|sales|customer|office|front|field|site|building|construction|property|fire|gas|electrical|plumbing|heating|solar|energy|security|legal|tax|finance|payroll|insurance|marketing|media|digital|design|data|software|web|cloud|network|systems|technical|project|product|business|people|talent|travel|event|events|sports|fitness|music|art|language|beauty|hair|nail|massage|fashion|flower`, "iu");
/**
 * A text without the tested company's name, for a request that may not hold it. `text` is the post's own words: a name it also uses in small letters
 * ("care" for a company called Care) is an ordinary word and stays, and so does one that says which kind of job it is.
 */
export function withoutCompany(said: string, company: string, text: string): string {
  const core = coreOf(company), first = /^[\p{L}\p{N}]+/u.exec(core)?.[0] ?? "";
  const ordinary = (name: string) => !/[^\p{L}\p{N}]/u.test(name) && (KIND_OF_JOB.test(name) || whole(escaped(name.toLowerCase()), "u").test(text));
  let out = said;
  for (const name of [company.trim(), core]) if (name && !ordinary(name)) out = out.replace(whole(escaped(name)), " ");
  // Many are called by the first word of their name alone.
  if (first.length > 2 && first !== core && !ordinary(first)) out = out.replace(whole(escaped(first), "gu"), " ");
  if (out === said) return said;
  // "Baker at Larkfield" is a baker, not a "Baker at".
  return trimmed(out.replace(/(?:\s+(?:at|for|with|bei|chez)|\s*@)(?=\s*(?:[,.;:|–—]|-\s|$))/giu, " ").replace(/\s+(?=[,.;:])/g, ""));
}
