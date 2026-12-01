// Job titles: abbreviations written out ("Sr. Mktg Mgr" -> "Senior Marketing
// Manager"), and the seniority and department each title means. The search
// filters (Apollo-style "Seniority" and "Department") use the same taxonomy.

import { isSingleCase, repairText } from "./text";

// The values match the Directory search filters (apps/web/src/lib/directory-search.ts).
export const SENIORITIES = ["owner", "founder", "c_suite", "partner", "vp", "head", "director", "manager", "senior", "staff", "entry", "intern"] as const;
export type Seniority = (typeof SENIORITIES)[number];
export const SENIORITY_LABELS: Record<Seniority, string> = {
  owner: "Owner",
  founder: "Founder",
  c_suite: "C-suite",
  partner: "Partner",
  vp: "Vice president",
  head: "Head",
  director: "Director",
  manager: "Manager",
  senior: "Senior",
  staff: "Individual contributor",
  entry: "Entry level",
  intern: "Intern",
};

export const DEPARTMENTS = [
  "executive", "sales", "marketing", "engineering", "product", "design", "operations", "finance", "human_resources",
  "information_technology", "customer_success", "legal", "education", "medical", "other",
] as const;
export type Department = (typeof DEPARTMENTS)[number];
export const DEPARTMENT_LABELS: Record<Department, string> = {
  executive: "Executive",
  sales: "Sales",
  marketing: "Marketing",
  engineering: "Engineering",
  product: "Product",
  design: "Design",
  operations: "Operations",
  finance: "Finance",
  human_resources: "People and HR",
  information_technology: "IT",
  customer_success: "Customer success",
  legal: "Legal",
  education: "Education",
  medical: "Medical and health",
  other: "Other",
};

/** Abbreviations written out wherever they stand, by lowercase spelling without dots. */
export const TITLE_ABBREVIATIONS: Readonly<Record<string, string>> = {
  sr: "Senior", snr: "Senior", jr: "Junior", jnr: "Junior", mgr: "Manager", mngr: "Manager", mgmt: "Management", dir: "Director",
  vp: "Vice President", svp: "Senior Vice President", evp: "Executive Vice President", avp: "Assistant Vice President",
  ceo: "Chief Executive Officer", cfo: "Chief Financial Officer", cmo: "Chief Marketing Officer", cto: "Chief Technology Officer",
  coo: "Chief Operating Officer", cio: "Chief Information Officer", ciso: "Chief Information Security Officer",
  cro: "Chief Revenue Officer", cpo: "Chief Product Officer", chro: "Chief Human Resources Officer", cdo: "Chief Data Officer",
  cso: "Chief Strategy Officer", gm: "General Manager", mktg: "Marketing", mkting: "Marketing", ops: "Operations", engr: "Engineer",
  exec: "Executive", asst: "Assistant", assoc: "Associate", coord: "Coordinator", rep: "Representative", reps: "Representatives",
  svcs: "Services", svc: "Service", dept: "Department", natl: "National", intl: "International", govt: "Government",
  pres: "President", supv: "Supervisor", supvr: "Supervisor", spec: "Specialist", cust: "Customer", sls: "Sales",
  biz: "Business", bd: "Business Development", bdr: "Business Development Representative", sdr: "Sales Development Representative",
  ae: "Account Executive", csm: "Customer Success Manager", hrbp: "HR Business Partner",
  admin: "Administrative", acct: "Account", eng: "Engineering", dev: "Development", tech: "Technical",
  proj: "Project", prog: "Program", mfg: "Manufacturing", purch: "Purchasing", acctg: "Accounting",
};
/**
 * At the end of a title some abbreviations name the person rather than the area:
 * "Software Eng" is an engineer, but "VP Eng", "Head of Eng" and "Eng Manager" mean engineering.
 */
const AT_END: Readonly<Record<string, string>> = {
  eng: "Engineer", dev: "Developer", admin: "Administrator", acct: "Accountant", tech: "Technician", prog: "Programmer",
};
/** Abbreviations kept as written (upper case) when a title is all one case. */
const ACRONYMS = new Set([
  "it", "hr", "qa", "ui", "ux", "ai", "ml", "seo", "sem", "ppc", "pr", "rn", "lpn", "np", "pa", "cpa", "crm", "erp", "saas", "b2b", "b2c",
  "us", "usa", "uk", "eu", "emea", "apac", "latam", "na", "dei", "esg", "r&d", "hvac", "llc", "inc", "md", "dds", "phd", "mba", "ehs",
  "hse", "sre", "devops", "api", "ios", "gis", "cad", "bim", "pmo", "kyc", "aml", "gtm", "abm", "ar", "ap", "fp&a", "cpg", "fmcg",
  "it/ot", "ot", "nyc", "la", "sf", "ii", "iii", "iv", "cnc", "plc", "ecommerce", "e-commerce", "b2b2c", "smb", "k-12", "k12",
]);
/** Words that make a last "Eng", "Dev" or "Admin" the area someone leads rather than their job. */
const AREA_WORDS = new Set(["vp", "vice", "president", "director", "dir", "head", "chief", "of", "manager", "mgr", "svp", "evp", "avp", "business", "lead"]);
const SMALL_WORDS = new Set(["of", "and", "for", "the", "in", "on", "at", "to", "a", "an", "with", "or", "by", "de"]);

/** One word of a title in title case, or upper case for acronyms. */
function caseTitleWord(w: string, i: number): string {
  const low = w.toLowerCase();
  if (ACRONYMS.has(low)) return low === "devops" ? "DevOps" : low === "ecommerce" ? "eCommerce" : low === "e-commerce" ? "E-commerce" : low.toUpperCase();
  if (i > 0 && SMALL_WORDS.has(low)) return low;
  return low.replace(/(^|[-/])(\p{Ll})/gu, (_, a: string, b: string) => a + b.toUpperCase());
}

export type CleanTitle = { title: string | null; seniority: Seniority | null; department: Department | null; fixes: ("text" | "abbr" | "case")[] };

const TOKEN = /([\p{L}\p{N}&']+\.?)/u;

/**
 * "SR. MKTG MGR" -> { title: "Senior Marketing Manager", seniority: "manager", department: "marketing" }.
 * The input has been through tidyField() and collapse() already.
 */
export function cleanTitle(raw: string): CleanTitle {
  const fixes = new Set<CleanTitle["fixes"][number]>();
  const rep = repairText(raw);
  if (rep.changed) fixes.add("text");
  let s = rep.text;
  // "V.P." and "S.V.P." as one word.
  s = s.replace(/\b([A-Za-z])\.([A-Za-z])\.(?:([A-Za-z])\.)?/g, (_m, a: string, b: string, c?: string) => a + b + (c ?? ""));
  const single = isSingleCase(s);
  const parts = s.split(TOKEN);
  // parts alternates separator, word, separator, word, ..., separator.
  const wordIdx = parts.map((_, i) => i).filter((i) => i % 2 === 1);
  const lowWords = wordIdx.map((i) => parts[i]!.toLowerCase().replace(/\.$/, ""));
  wordIdx.forEach((i, n) => {
    const w = parts[i]!;
    const key = lowWords[n]!;
    const last = n === wordIdx.length - 1;
    const personWord = last && AT_END[key] && !lowWords.slice(0, n).some((x) => AREA_WORDS.has(x));
    let out: string | undefined = personWord ? AT_END[key] : TITLE_ABBREVIATIONS[key];
    // Two-letter abbreviations only when written in capitals ("AE", "BD"), not as words.
    if ((key === "ae" || key === "bd") && !/^[A-Z]{2}\.?$/.test(w)) out = undefined;
    if (out) {
      parts[i] = out;
      fixes.add("abbr");
    } else if (single) {
      const c = caseTitleWord(w, n);
      if (c !== w) fixes.add("case");
      parts[i] = c;
    }
  });
  const title = parts.join("").replace(/\s+/g, " ").trim().slice(0, 200) || null;
  return { title, seniority: title ? seniorityOfTitle(title) : null, department: title ? departmentOfTitle(title) : null, fixes: [...fixes] };
}

/**
 * A rule matches a lowercased title when any of `any` appears as a whole word
 * or phrase and none of `none` does. The words are RE2-compatible regular
 * expression fragments, so the Mac app's search builds the same rules as SQL
 * (apps/mac/src/engine/directory/taxonomy.ts, from TITLE_RULE_SQL()).
 */
export type TitleRule<T extends string> = { value: T; any: string[]; none?: string[] };
// Word edges are any non-letter: an accented letter belongs to the word ("président" is not "pr", public relations).
const wordsRe = (words: readonly string[]) => `(^|[^\\p{L}])(${words.join("|")})([^\\p{L}]|$)`;

/** Titles of people who work for a partner, not partners of the firm. */
const NOT_A_PARTNER = [
  "partner (manager|marketing|success|development|sales|programs?|relations|engineer|operations|accounts?|enablement|specialist|coordinator|executive|director|lead|ecosystem|network)",
  "(business|channel|hr|people|strategic|technology|alliances?|implementation|solutions?|talent|acquisition|recruiting|delivery|integration|success|training) partner",
];

/** Seniority, checked in order on the title; "staff" (an individual contributor) when none matches. */
export const SENIORITY_RULES: TitleRule<Seniority>[] = [
  { value: "entry", any: ["executive assistant", "personal assistant", "(assistant|secretary|ea|pa) to"] },
  { value: "intern", any: ["intern", "internship", "apprentice", "apprenticeship", "trainee", "working student", "co-?op"] },
  { value: "founder", any: ["founder", "co-?founder", "co founder", "founding partner"] },
  { value: "owner", any: ["owner", "co-?owner", "proprietor", "sole trader", "self[- ]employed", "principal owner"], none: ["(product|process|account|data|business process) owner"] },
  { value: "vp", any: ["vice[- ]president", "vp", "svp", "evp", "avp", "v\\.p\\."] },
  {
    value: "c_suite",
    any: ["chief", "ceo", "cfo", "cto", "coo", "cmo", "cio", "cro", "cpo", "ciso", "chro", "cdo", "c-level", "president", "managing director",
      "executive director", "chairman", "chairwoman", "chairperson", "chair of the board", "board member", "general partner"],
  },
  { value: "partner", any: ["partner", "managing partner"], none: NOT_A_PARTNER },
  { value: "head", any: ["head of", "head"] },
  { value: "director", any: ["director", "dir", "general manager", "gm", "dean", "superintendent"] },
  { value: "manager", any: ["manager", "mgr", "management", "supervisor", "team lead", "team leader", "foreman", "forewoman", "captain"] },
  { value: "senior", any: ["senior", "sr", "principal", "staff engineer", "lead", "expert", "architect", "distinguished", "fellow", "iii", "iv"], none: ["lead gen", "lead generation"] },
  { value: "entry", any: ["assistant", "junior", "jr", "graduate", "grad", "student", "entry[- ]level", "associate", "coordinator"] },
];

/** Departments, checked in order: the first match wins; "other" for a title with no area. */
export const DEPARTMENT_RULES: TitleRule<Department>[] = [
  {
    value: "executive",
    any: ["ceo", "chief executive", "founder", "co-?founder", "co founder", "owner", "co-?owner", "proprietor", "president", "managing director", "md",
      "general manager", "gm", "chief of staff", "managing partner", "founding partner", "partner", "principal owner", "chairman", "chairwoman",
      "chairperson", "chair of the board", "board member", "executive director", "sole trader", "self[- ]employed"],
    none: ["vice[- ]president", "vp", "svp", "evp", "avp", "(product|process|account|data) owner", "physician", "doctor", "dentist", "surgeon", "nurse", ...NOT_A_PARTNER],
  },
  {
    value: "customer_success",
    any: ["customer success", "client success", "customer support", "customer service", "customer care", "customer experience", "cx", "technical support",
      "tech support", "help ?desk", "service desk", "support (engineer|specialist|agent|representative|manager|lead)", "account management", "client services",
      "client relations", "onboarding"],
  },
  {
    value: "legal",
    any: ["legal", "lawyer", "attorney", "counsel", "paralegal", "solicitor", "barrister", "compliance", "general counsel", "litigation", "contracts manager",
      "privacy officer", "notary"],
  },
  {
    value: "finance",
    any: ["chief financial", "finance", "financial", "accounting", "accountant", "accounts (payable|receivable)", "bookkeep(er|ing)", "controller", "comptroller",
      "treasur(er|y)", "tax", "audit(or)?", "payroll", "fp&a", "billing", "credit analyst", "actuar(y|ial)", "investment", "investor relations", "cfo", "bursar"],
  },
  {
    value: "human_resources",
    any: ["human resources", "hr", "people (operations|partner|team|officer)", "chief people", "talent", "recruit(er|ing|ment)", "hiring", "staffing",
      "learning and development", "l&d", "compensation", "benefits", "hrbp", "workforce", "employee experience", "chro"],
  },
  {
    value: "medical",
    any: ["physician", "doctor", "nurse", "nursing", "medical", "clinical", "clinician", "surgeon", "dentist", "dental", "hygienist", "pharmacist", "pharmacy",
      "therapist", "therapy", "physio[a-z]*", "chiropractor", "optometrist", "veterinar(y|ian)", "psychologist", "psychiatrist", "counsell?or", "paramedic", "emt",
      "radiolog[a-z]*", "patient", "health ?care", "caregiver", "midwife", "rn", "lpn", "np", "dds", "anesthesi[a-z]*", "cardiolog[a-z]*", "oncolog[a-z]*",
      "pediatric[a-z]*", "orthodont[a-z]*"],
  },
  {
    value: "education",
    any: ["teacher", "teaching", "professor", "lecturer", "instructor", "tutor", "educator", "education", "school", "principal of", "dean", "faculty", "academic",
      "curriculum", "librarian", "superintendent of schools", "student services", "admissions"],
  },
  {
    value: "design",
    any: ["design(er)?", "ux", "ui", "user experience", "user interface", "creative director", "art director", "graphic", "illustrator", "visual", "brand designer",
      "interior design", "animator", "photographer", "videographer"],
  },
  {
    value: "marketing",
    any: ["marketing", "cmo", "brand", "growth", "demand gen(eration)?", "content", "seo", "sem", "ppc", "social media", "communications", "comms",
      "public relations", "pr", "copywriter", "digital marketing", "advertising", "campaign", "community manager", "events?", "media buyer", "product marketing",
      "influencer"],
  },
  {
    value: "sales",
    any: ["sales", "cro", "chief revenue", "revenue", "account executive", "business development", "bdr", "sdr", "account manager", "key account", "inside sales",
      "outside sales", "territory", "channel", "partnerships?", "alliances", "pre-?sales", "sales engineer", "solutions consultant", "commercial", "retail associate",
      "merchandis(er|ing)", "realtor", "real estate agent", "broker", "loan officer", "insurance agent", "agent"],
  },
  {
    value: "product",
    any: ["product (manager|owner|management|lead|director|head|analyst)", "head of product", "vp product", "chief product", "cpo", "product"],
  },
  {
    value: "information_technology",
    any: ["information technology", "it", "cio", "ciso", "chief information", "systems? admin(istrator)?", "sysadmin", "network", "infrastructure", "helpdesk",
      "security analyst", "cyber ?security", "information security", "infosec", "database admin(istrator)?", "dba", "technology manager", "desktop support",
      "it support"],
  },
  {
    value: "engineering",
    any: ["engineer(ing)?", "developer", "development", "software", "programmer", "cto", "chief technology", "devops", "sre", "data scientist", "data engineer",
      "machine learning", "ml", "ai", "architect", "qa", "quality assurance", "tester", "firmware", "hardware", "mechanical", "electrical", "civil",
      "technical lead", "tech lead", "r&d", "research and development", "scientist", "researcher", "analyst programmer"],
  },
  {
    value: "operations",
    any: ["operations", "ops", "coo", "chief operating", "logistics", "supply chain", "procurement", "purchasing", "buyer", "warehouse", "fulfill?ment",
      "facilities", "manufacturing", "production", "plant", "quality", "safety", "ehs", "hse", "project manager", "program manager", "pmo", "office manager",
      "administrator", "administrative", "admin", "receptionist", "assistant", "dispatcher", "driver", "fleet", "inventory", "maintenance",
      "technician", "construction", "foreman", "superintendent", "scheduler", "planner", "operator", "chef", "cook", "restaurant", "store manager"],
  },
];

const compiled = new Map<readonly string[], RegExp>();
const test = (words: readonly string[], t: string) => {
  let re = compiled.get(words);
  if (!re) compiled.set(words, (re = new RegExp(wordsRe(words), "u")));
  return re.test(t);
};
function firstRule<T extends string>(rules: TitleRule<T>[], title: string): T | null {
  const t = title.toLowerCase();
  for (const r of rules) if (test(r.any, t) && !(r.none && test(r.none, t))) return r.value;
  return null;
}

/** The seniority a title means; "staff" (an individual contributor) when it names a job without rank. */
export function seniorityOfTitle(title: string | null | undefined): Seniority | null {
  if (!title?.trim()) return null;
  return firstRule(SENIORITY_RULES, title) ?? "staff";
}

/** The department a title belongs to; "executive" for general management (CEO, founder, owner, president, MD), "other" for a title with no area. */
export function departmentOfTitle(title: string | null | undefined): Department | null {
  if (!title?.trim()) return null;
  return firstRule(DEPARTMENT_RULES, title) ?? "other";
}

/** A rule list as a SQL CASE on `col` (lowercased inside), for DuckDB; `fallback` when nothing matches. */
export function titleRuleSql<T extends string>(rules: TitleRule<T>[], col: string, fallback: T): string {
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const arms = rules.map((r) => `when regexp_matches(lower(${col}), ${q(wordsRe(r.any))})${r.none ? ` and not regexp_matches(lower(${col}), ${q(wordsRe(r.none))})` : ""} then ${q(r.value)}`);
  return `case when ${col} is null or trim(${col}) = '' then null ${arms.join(" ")} else ${q(fallback)} end`;
}
