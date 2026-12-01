import { DEPARTMENT_LABELS, departmentOfTitle, seniorityOfTitle, type Department, type Seniority } from "../clean/titles";
import { TitleClassifier } from "../models/titles";
import { findQuote, scrubQuote, snippet } from "./evidence";
import type { TextModels } from "./models";
import { jobTechList, type TechArea } from "./tech-list";

// Job posts into needs: for each post climbOS already collects (career pages
// and the job boards they link, Remote OK, USAJOBS), the tools it names, the
// initiatives it describes, the team, level and place, remote or not, and any
// published pay. Rules first; the local models only where the gate lets them
// (packages/leads/quality/job-needs.ts). Every value quotes the post.

export type JobPostInput = {
  title: string;
  department?: string | null;
  location?: string | null;
  /** Plain text of the post (the feeds give an excerpt; never stored whole). */
  text?: string | null;
  /** The post's own page, else the board's. */
  url: string;
  /** greenhouse, lever, …, website, remoteok, usajobs. */
  source: string;
  compensation?: string | null;
  tags?: string[];
  posted?: string | null;
};

export type Quoted<T> = { value: T; quote: string; method: "rules" | "e5" | "qwen" };

export type JobNeeds = {
  key: string;
  title: string;
  url: string;
  sources: string[];
  tools: { name: string; area: TechArea; quote: string }[];
  initiatives: { what: string; area: InitiativeArea; quote: string; method: "rules" | "qwen" }[];
  department: Quoted<Department> | null;
  seniority: Quoted<Seniority> | null;
  location: string | null;
  remote: Quoted<"remote" | "hybrid" | "onsite"> | null;
  budget: Quoted<string> | null;
  posted: string | null;
};

export type InitiativeArea = "technology" | "operations" | "hiring";

/** Initiatives the rules know: a short English label, its area and the words that say it (several languages). */
export const INITIATIVES: { what: string; area: InitiativeArea; re: RegExp }[] = [
  { what: "migrating to the cloud", area: "technology", re: /\b(cloud migration|migrat\w* (?:\w+ ){0,4}(?:to|into|in) (?:the |die |le )?(?:cloud|aws|azure|gcp|google cloud)|mov(?:e|ing) (?:\w+ ){0,3}to the cloud|migration vers le cloud|cloud[- ]transformation)\b/i },
  { what: "an ERP project", area: "technology", re: /\b((?:implement\w*|roll(?:ing)?[- ]out|introduc\w*|einführung|migrat\w*|migration|transition\w*|upgrad\w*|déploiement|implantación) (?:\w+ ){0,4}(?:s\/4 ?hana|sap|erp|netsuite|dynamics 365 (?:finance|business central)|oracle fusion)|s\/4 ?hana[- ](?:migration|transformation|conversion|project|programme|program|umstellung))\b/i },
  { what: "a CRM project", area: "technology", re: /\b((?:implement\w*|roll(?:ing)?[- ]out|introduc\w*|einführung|migrat\w*|rebuild\w*) (?:\w+ ){0,3}(?:crm|salesforce|hubspot)|crm[- ](?:implementation|migration|project|rollout))\b/i },
  { what: "modernising legacy systems", area: "technology", re: /\b((?:monolith\w*|legacy (?:\w+ ){0,2}(?:systems?|platform|stack|code(?:base)?)) (?:\w+ ){0,5}(?:to|into) (?:a )?(?:micro-?services|modern|cloud)|re-?platform\w*|moderni[sz]\w* (?:our |the )?(?:legacy|core|tech(?:nology)?) (?:\w+ ){0,2}(?:systems?|platform|stack)|micro-?services migration)\b/i },
  { what: "building a new team", area: "hiring", re: /\b((?:build|building|establish\w*|set(?:ting)? up|stand(?:ing)? up|creat\w*) (?:out )?(?:a |an |our |the )?(?:brand[- ])?new (?:\w+ ){0,3}(?:team|function|department|practice|unit)|(?:establish|oversee|build|lead) (?:and \w+ )?a new function|first (?:\w+ ){0,2}hire|founding (?:engineer|member|team)|aufbau (?:eines|einer|des|der|unseres|unserer) (?:neuen )?\w*(?:teams?|bereich\w*|abteilung)|(?:créer|construire|monter) (?:une|la|notre) (?:nouvelle )?(?:équipe|fonction))\b/i },
  { what: "building a data team", area: "technology", re: /\b((?:build|building|establish\w*|grow\w*|scal\w*|set(?:ting)? up) (?:out )?(?:a |an |our |the )?(?:new )?(?:modern )?data (?:team|platform|warehouse|function|infrastructure|stack|capabilit\w+)|aufbau (?:einer|eines|unserer) data)\b/i },
  { what: "a new site", area: "operations", re: /\b((?:new|opening (?:a |our |the )?(?:new )?)(?:\w+ ){0,2}(?:warehouse|plant|factory|facility|production site|site|distribution cent(?:er|re)|fulfil?ment cent(?:er|re)|hub|store|office|clinic|hotel)s?|neue[nsr]? (?:standort|werk|lager|produktionsstandort|niederlassung|produktionsstätte)\w*|nouvel(?:le)? (?:usine|site|entrepôt|agence)|nuev[oa] (?:almacén|centro|planta|oficina|tienda)|nieuwe (?:vestiging|locatie|fabriek|winkel))\b/i },
  { what: "expanding into new markets", area: "operations", re: /\b(international expansion|(?:expan\w+|launch\w*|enter\w*|grow\w*) (?:\w+ ){0,3}(?:into|in|to) (?:new )?(?:markets?|countries|regions)|expansion (?:into|in|to) (?:\w+ ){0,2}(?:\p{Lu}\w+|new)|market entry|markteintritt|neue märkte|expansion nach|nouveaux marchés|expansion (?:en|vers)|nuevos mercados|nieuwe markten)\b/iu },
  { what: "a digital transformation", area: "technology", re: /\b(digital transformation|digitali[sz]ation (?:of|programme|program|strategy)|digitalisierung|transformation digitale|transformación digital|digitale transformatie)\b/i },
  { what: "automating processes", area: "operations", re: /\b(automat\w+ (?:our |the |of )?(?:\w+ ){0,2}(?:process\w*|workflows?|operations)|process automation|prozessautomatisierung|automatisation des processus)\b/i },
  { what: "adopting AI", area: "technology", re: /\b((?:adopt\w*|integrat\w*|embed\w*|deploy\w*|roll(?:ing)? out|introduc\w*) (?:\w+ ){0,3}(?:generative ai|gen ?ai|ai tools|ai solutions|llms?|ai(?:-powered)? (?:features|capabilities))|ai transformation|ki[- ]einführung)\b/i },
  { what: "scaling operations", area: "operations", re: /\b(scal(?:e|ing) (?:up )?(?:our|the) (?:\w+ ){0,2}(?:operations|production|capacity|supply chain|logistics|fulfil?ment)|ramp(?:ing)? up (?:production|capacity)|kapazitätsausbau)\b/i },
  { what: "launching a new product", area: "technology", re: /\b(launch(?:ing)? (?:a |our |the )?new (?:\w+ ){0,2}(?:product|platform|service|app|offering)|go-to-market (?:for|of) (?:a |our )?new|new product launch)\b/i },
  { what: "preparing for a certification or regulation", area: "operations", re: /\b((?:prepar\w+ for|achiev\w+|obtain\w*|working towards) (?:\w+ ){0,2}(?:soc ?2|iso 27001|iso 9001|certification|accreditation|nis ?2|dora|csrd)|(?:soc ?2|iso 27001) (?:readiness|certification project))\b/i },
];

const REMOTE = /\b(fully remote|100\s?% remote|remote[- ]first|remote[- ]friendly|work from anywhere|work from home|remote(?: position| role| job| work)?|télétravail (?:complet|total)|teletrabajo|remoto|mobiles arbeiten|homeoffice)\b/i;
const HYBRID = /\b(hybrid|hybride?|\d days? (?:a|per) week (?:in|from) (?:the |our )?office|teilweise remote|télétravail partiel|semipresencial)\b/i;
const ONSITE = /\b(on[- ]?site|in[- ]office|office[- ]based|vor ort|sur site|presencial|shifts?|schicht\w*|warehouse floor|in person)\b/i;

const MONEY = String.raw`(?:[$€£¥]|USD|EUR|GBP|CAD|AUD|CHF|SEK|NOK|DKK|US\$|CA\$|A\$)`;
const NUM = String.raw`\d{1,3}(?:[.,  ]\d{3})*(?:[.,]\d+)?\s?(?:k|K|tsd\.?|Tsd\.?)?`;
const BUDGET = new RegExp(
  String.raw`(?:${MONEY}\s?${NUM}(?:\s?${MONEY})?\s?(?:-|–|—|to|bis|à|a|tot|and)\s?${MONEY}?\s?${NUM}(?:\s?${MONEY})?|${NUM}\s?${MONEY}\s?(?:-|–|to|bis|à|tot)\s?${NUM}\s?${MONEY}|(?:salary|gehalt|salaire|salario|budget|pay range|compensation)[^.\n]{0,30}?${MONEY}\s?${NUM}(?:\s?${MONEY})?)(?:\s?(?:per|/|a|an|pro|par)\s?(?:year|annum|yr|hour|hr|month|jahr|stunde|monat|an|année|heure|mois|año|hora|mes|jaar|uur|maand))?`,
  "i",
);

const norm = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

/** A post's title without gender markers, codes and remote tags, for matching the same post across sources. */
export function titleKey(title: string): string {
  return norm(title)
    .replace(/\((?:m|w|f|d|x|h|v|n|all genders?|gn\*?)(?:\s*[/|,]\s*(?:m|w|f|d|x|h|v|n|div))*\)/gi, " ")
    .replace(/\b(?:m|w|f)\s*\/\s*(?:w|m|f)\s*\/\s*(?:d|x|div)\b/g, " ")
    .replace(/\b(?:remote|hybrid|full[- ]time|part[- ]time|vollzeit|teilzeit|cdi|cdd)\b/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const cityKey = (loc: string | null | undefined) => {
  const c = norm(loc ?? "").split(/[,;/|(-]/)[0]!.trim();
  return /remote|anywhere|worldwide/.test(c) ? "remote" : c.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
};

const words = (text: string | null | undefined) => new Set(norm(text ?? "").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3));

/** True when two post texts are the same post: 80% of their words shared (job boards reformat, they don't rewrite). */
function sameText(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  if (x.size < 20 || y.size < 20) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both) >= 0.8;
}

/** The post's key: its title and city. Two sources of one post get one key (see dedupePosts). */
export function postKey(p: Pick<JobPostInput, "title" | "location">): string {
  return `${titleKey(p.title)}|${cityKey(p.location)}`;
}

/**
 * The same post across sources (a career page and a job board) once: the same title in the same city (or with a
 * city on only one side), and, when both have text, the same text. One employer posts the same title in many
 * cities, and its posts share their "about us": neither alone makes a duplicate. The first post wins; the
 * others add their source.
 */
export function dedupePosts<T extends JobPostInput>(posts: readonly T[]): (T & { key: string; sources: string[] })[] {
  const out: (T & { key: string; sources: string[] })[] = [];
  for (const p of posts) {
    const tk = titleKey(p.title);
    const ck = cityKey(p.location);
    const same = out.find((o) => {
      if (titleKey(o.title) !== tk) return false;
      const oc = cityKey(o.location);
      if (oc !== ck && oc && ck) return false;
      return !(o.text && p.text && o.text.length >= 200 && p.text.length >= 200) || sameText(o.text, p.text);
    });
    if (same) {
      if (!same.sources.includes(p.source)) same.sources.push(p.source);
      if (!same.text && p.text) same.text = p.text;
      if (!same.compensation && p.compensation) same.compensation = p.compensation;
      continue;
    }
    out.push({ ...p, key: `${tk}|${ck}`, sources: [p.source] });
  }
  return out;
}

const sentences = (text: string) => text.split(/(?<=[.!?•;])\s+|\n+/).map((s) => s.trim()).filter(Boolean);

function quoteAt(text: string, m: RegExpMatchArray): string {
  const at = m.index ?? 0;
  let start = 0;
  for (const s of sentences(text)) {
    const i = text.indexOf(s, start);
    if (i <= at && at < i + s.length) return scrubQuote(snippet(s, at - i, at - i + m[0].length));
    start = i >= 0 ? i + s.length : start;
  }
  return scrubQuote(snippet(text, at, at + m[0].length));
}

/** Departments by words the English title rules (clean/titles.ts) don't know: German, French, Spanish, Dutch, Swedish. */
const DEPT_WORDS: [RegExp, Department][] = [
  [/(buchhalt|finanz|controll|comptab|contabl|boekhoud|redovis|ekonom|tresor|steuer|fiscal|payroll(?! .*benefits)|lohn)/i, "finance"],
  [/(personal(?!.*trainer)|recrut|recruit|reclut|rh\b|ressources humaines|recursos humanos|\bhr\b|people (?:partner|ops)|benefits|négociations collectives|talent)/i, "human_resources"],
  [/(lager|logisti|fahrer|chauffeur|conduct(?:eur|or)|magasin|almac[ée]n|entrep[ôo]t|warehouse|driver|einkauf|achats?\b|compras|inköp|inkoop|procurement|purchas|supply chain|produktion|fertigung|production|monteur|techniker|elektriker|install)/i, "operations"],
  [/(vertrieb|verkauf|vente|commercial|ventas|verkoop|sälj|account (?:executive|manager|development)|business development)/i, "sales"],
  [/(entwickl|ingénieur|ingeniero|développeur|desarrollador|ontwikkel|utvecklare|programm|softwar|engineer|data scien|data analy)/i, "engineering"],
  [/(market|kommunikation|communication|comunicaci)/i, "marketing"],
];

function departmentOf(title: string, field: string | null | undefined): Department | null {
  const byTitle = departmentOfTitle(title);
  if (byTitle && byTitle !== "other") return byTitle;
  for (const [re, d] of DEPT_WORDS) if (re.test(title)) return d;
  if (field) {
    for (const [re, d] of DEPT_WORDS) if (re.test(field)) return d;
    const f = departmentOfTitle(field);
    if (f && f !== "other") return f;
  }
  return byTitle;
}

function seniorityOf(title: string): Seniority | null {
  if (/\b(practicante|praktikant\w*|stagiaire|pasante|becari[oa]|werkstudent\w*|trainee|intern(ship)?|stage)\b/i.test(title)) return "intern";
  if (/\(?\b(junior|jr\.?)\b/i.test(title)) return "entry";
  if (/^\s*associate\b|\bassociate,/i.test(title)) return "staff";
  if (/\bresponsable\b/i.test(title)) return "manager";
  if (/\b(leiter(in)?|teamleitung)\b/i.test(title)) return "head";
  return seniorityOfTitle(title);
}

/** The needs one post states, by the rules. `employer`: its own products aren't tools it's buying. */
export function ruleNeeds(p: JobPostInput & { key?: string; sources?: string[] }, employer?: string | null): JobNeeds {
  const body = (p.text ?? "").slice(0, 6000);
  const all = [p.title, p.tags?.join(", "), body].filter(Boolean).join("\n");
  const tools: JobNeeds["tools"] = [];
  const own = employer ? norm(employer).replace(/[^\p{L}\p{N}]+/gu, "") : "";
  for (const t of jobTechList()) {
    if (own && own.length >= 3 && norm(t.name).replace(/[^\p{L}\p{N}]+/gu, "") === own) continue;
    const m = all.match(t.re);
    if (m && !tools.some((x) => x.name === t.name)) tools.push({ name: t.name, area: t.area, quote: quoteAt(all, m) });
  }
  const initiatives: JobNeeds["initiatives"] = [];
  for (const it of INITIATIVES) {
    const m = body.match(it.re);
    if (m && !initiatives.some((x) => x.what === it.what)) initiatives.push({ what: it.what, area: it.area, quote: quoteAt(body, m), method: "rules" });
  }
  // A data team is a new team too; keep the more specific one.
  const specific = initiatives.some((i) => i.what === "building a data team");
  const ini = specific ? initiatives.filter((i) => i.what !== "building a new team") : initiatives;
  const dept = departmentOf(p.title, p.department);
  const sen = seniorityOf(p.title);
  const loc = p.location?.trim() || null;
  let remote: JobNeeds["remote"] = null;
  const lm = loc?.match(REMOTE) ?? null;
  const hm = loc?.match(HYBRID) ?? body.match(HYBRID);
  if (hm) remote = { value: "hybrid", quote: loc && loc.match(HYBRID) ? loc : quoteAt(body, hm), method: "rules" };
  else if (lm) remote = { value: "remote", quote: loc!, method: "rules" };
  else {
    const rm = body.match(REMOTE);
    const om = body.match(ONSITE);
    if (rm && !om) remote = { value: "remote", quote: quoteAt(body, rm), method: "rules" };
    else if (om && !rm) remote = { value: "onsite", quote: quoteAt(body, om), method: "rules" };
  }
  let budget: JobNeeds["budget"] = null;
  if (p.compensation?.trim()) budget = { value: p.compensation.trim().slice(0, 120), quote: p.compensation.trim().slice(0, 160), method: "rules" };
  else {
    const bm = body.match(BUDGET);
    if (bm) budget = { value: bm[0].trim(), quote: quoteAt(body, bm), method: "rules" };
  }
  return {
    key: p.key ?? postKey(p),
    title: p.title,
    url: p.url,
    sources: p.sources ?? [p.source],
    tools,
    initiatives: ini,
    department: dept ? { value: dept, quote: p.title, method: "rules" } : null,
    seniority: sen ? { value: sen, quote: p.title, method: "rules" } : null,
    location: loc,
    remote,
    budget,
    posted: p.posted ?? null,
  };
}

const QWEN_SCHEMA = {
  type: "object",
  properties: {
    initiatives: {
      type: "array",
      maxItems: 3,
      items: { type: "object", properties: { what: { type: "string", maxLength: 60 }, area: { type: "string", enum: ["technology", "operations", "hiring"] }, quote: { type: "string", maxLength: 200 } }, required: ["what", "area", "quote"] },
    },
  },
  required: ["initiatives"],
};
const QWEN_SYSTEM =
  "You read one job post and list at most three business initiatives the company says it is undertaking: projects such as migrating systems, implementing software, building a new team or function, opening a site, entering a market, automating processes. Not the job's everyday duties and not the company's general description. Each needs a quote copied word for word from the post (5 to 25 words). 'what' is a short English phrase starting with a verb in -ing or 'a new'. Leave the list empty when the post names none. Answer only with JSON.";

const DUTY = /\b(manage|support|maintain|assist|ensure|responsible|collaborate|work closely|communicate|report|handle|answer|respond|day-to-day|daily)\b/i;

/** Qwen's initiatives for one post, each checked against the post's text. */
export async function qwenInitiatives(m: TextModels, post: JobPostInput): Promise<JobNeeds["initiatives"]> {
  const text = (post.text ?? "").slice(0, 3500);
  if (!m.has.llm || text.length < 200) return [];
  const r = await m.generateJson<{ initiatives?: { what?: unknown; area?: unknown; quote?: unknown }[] }>(`Job title: ${post.title}\n\nJob post:\n${text}`, QWEN_SCHEMA, { system: QWEN_SYSTEM, maxTokens: 300 });
  const out: JobNeeds["initiatives"] = [];
  const lines = sentences(text);
  for (const x of Array.isArray(r?.initiatives) ? r!.initiatives! : []) {
    const what = typeof x.what === "string" ? x.what.replace(/\s+/g, " ").trim().toLowerCase() : "";
    const area = x.area === "technology" || x.area === "operations" || x.area === "hiring" ? x.area : null;
    if (!what || what.length > 60 || !area || DUTY.test(what)) continue;
    const q = typeof x.quote === "string" ? findQuote(lines, x.quote) : null;
    if (q) out.push({ what, area, quote: scrubQuote(q), method: "qwen" });
  }
  return out;
}

export type NeedsOptions = { models?: TextModels | null; steps?: { e5?: boolean; qwen?: boolean }; signal?: AbortSignal; employer?: string | null };

const classifiers = new WeakMap<object, TitleClassifier>();

/** Needs for a company's posts: deduplicated, rules first, then the models the gate allows. */
export async function extractJobNeeds(posts: readonly JobPostInput[], opts: NeedsOptions = {}): Promise<JobNeeds[]> {
  const unique = dedupePosts(posts);
  const out = unique.map((p) => ruleNeeds(p, opts.employer));
  const m = opts.models;
  if (m?.has.embed && opts.steps?.e5) {
    let tc = classifiers.get(m);
    if (!tc) classifiers.set(m, (tc = new TitleClassifier(m)));
    const todo = out.map((n, i) => ({ n, i })).filter(({ n }) => !n.department || n.department.value === "other");
    if (todo.length) {
      const verdicts = await tc.classify(todo.map(({ n }) => n.title));
      verdicts.forEach((v, j) => {
        if (v.source === "e5" && v.department) todo[j]!.n.department = { value: v.department, quote: todo[j]!.n.title, method: "e5" };
      });
    }
  }
  if (m?.has.llm && opts.steps?.qwen) {
    for (let i = 0; i < unique.length; i++) {
      if (opts.signal?.aborted) break;
      const found = await qwenInitiatives(m, unique[i]!);
      for (const f of found) if (!out[i]!.initiatives.some((x) => x.what === f.what)) out[i]!.initiatives.push(f);
    }
  }
  return out;
}

export const departmentLabel = (d: Department) => DEPARTMENT_LABELS[d];
