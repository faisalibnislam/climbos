// Job titles: abbreviations written out ("Sr. Mktg Mgr" -> "Senior Marketing
// Manager"), and the seniority and department each title means. The search
// filters (Apollo-style "Seniority" and "Department") use the same taxonomy.

import { isSingleCase, repairText } from "./text";

export const SENIORITIES = ["owner", "c_level", "vp", "director", "manager", "senior", "staff", "entry"] as const;
export type Seniority = (typeof SENIORITIES)[number];
export const SENIORITY_LABELS: Record<Seniority, string> = {
  owner: "Owner or founder",
  c_level: "C-level",
  vp: "Vice president",
  director: "Head or director",
  manager: "Manager",
  senior: "Senior individual contributor",
  staff: "Individual contributor",
  entry: "Entry level or intern",
};

export const DEPARTMENTS = [
  "sales", "marketing", "engineering", "product", "design", "operations", "finance", "hr", "legal", "it", "customer_success",
  "education", "medical", "other",
] as const;
export type Department = (typeof DEPARTMENTS)[number];
export const DEPARTMENT_LABELS: Record<Department, string> = {
  sales: "Sales",
  marketing: "Marketing",
  engineering: "Engineering",
  product: "Product",
  design: "Design",
  operations: "Operations",
  finance: "Finance",
  hr: "HR and people",
  legal: "Legal",
  it: "IT",
  customer_success: "Customer success and support",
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

// Seniority, checked in order on the written-out title.
const SENIORITY_RULES: [RegExp, Seniority][] = [
  [/\b(intern|internship|trainee|apprentice|graduate|grad|student|entry[- ]level|junior|jr|working student|co-?op)\b/i, "entry"],
  [/\b(owner|co-?owner|founder|co-?founder|cofounder|proprietor|sole trader|self[- ]employed|managing partner|founding partner|principal owner)\b|(?<!\b(business|channel|hr|people|strategic|technology|alliance|implementation|solutions?) )\bpartner\b(?! (manager|marketing|success|development|sales|program|relations|engineer|operations|account|enablement|specialist|coordinator|executive|director|lead))/i, "owner"],
  [/\b(chief [a-z ]*officer|chief executive|chief of staff|c-level|ceo|cfo|cto|coo|cmo|cio|president|managing director|executive director|chairman|chairwoman|chairperson|chair of the board|board member|general partner)\b/i, "c_level"],
  [/\b(vice president|vp|vice-president|svp|evp|avp)\b/i, "vp"],
  [/\b(head|director|dir|general manager|gm|chief|dean|superintendent)\b/i, "director"],
  [/\b(manager|mgr|management|supervisor|team lead|team leader|foreman|forewoman|officer in charge|captain)\b/i, "manager"],
  [/\b(senior|sr|principal|staff engineer|lead(?! gen)|expert|architect|distinguished|fellow|iii|iv)\b/i, "senior"],
];

/** The seniority a title means; "staff" (an individual contributor) when it names a job without rank. */
export function seniorityOfTitle(title: string | null | undefined): Seniority | null {
  if (!title?.trim()) return null;
  // "Assistant to the CEO" and "Executive Assistant" aren't C-level.
  const t = title.replace(/\b(assistant|secretary|ea|pa) to (the )?.*$/i, "assistant").replace(/\bexecutive assistant\b/i, "assistant");
  // Vice president of something before "president".
  if (/\b(vice president|vp|vice-president|svp|evp|avp)\b/i.test(t) && !/\b(senior vice president|executive vice president)\b.*\bchief\b/i.test(t)) {
    if (/\b(intern)\b/i.test(t)) return "entry";
    return "vp";
  }
  for (const [re, level] of SENIORITY_RULES) if (re.test(t)) return level;
  return "staff";
}

// Departments, checked in order: the first match wins.
const DEPARTMENT_RULES: [RegExp, Department][] = [
  [/\b(customer success|client success|customer support|customer service|customer care|customer experience|cx|technical support|tech support|help ?desk|service desk|support (engineer|specialist|agent|representative|manager|lead)|account management|client services|client relations|onboarding)\b/i, "customer_success"],
  [/\b(legal|lawyer|attorney|counsel|paralegal|solicitor|barrister|compliance|general counsel|litigation|contracts manager|privacy officer|notary)\b/i, "legal"],
  [/\b(chief financial|finance|financial|accounting|accountant|accounts (payable|receivable)|bookkeep(er|ing)|controller|comptroller|treasur(er|y)|tax|audit(or)?|payroll|fp&a|billing|credit analyst|actuar(y|ial)|investment|investor relations|cfo|bursar)\b/i, "finance"],
  [/\b(human resources|hr|people (operations|partner|team|officer)|chief people|talent|recruit(er|ing|ment)|hiring|staffing|learning and development|l&d|compensation|benefits|hrbp|workforce|employee experience|chro)\b/i, "hr"],
  [/\b(physician|doctor|nurse|nursing|medical|clinical|clinician|surgeon|dentist|dental|hygienist|pharmacist|pharmacy|therapist|therapy|physio|chiropractor|optometrist|veterinar(y|ian)|psychologist|psychiatrist|counsel(l)?or|paramedic|emt|radiolog|patient|health ?care|healthcare|caregiver|midwife|rn|lpn|np|dds|anesthesi|cardiolog|oncolog|pediatric|orthodont)\b/i, "medical"],
  [/\b(teacher|teaching|professor|lecturer|instructor|tutor|educator|education|school|principal of|dean|faculty|academic|curriculum|librarian|superintendent of schools|student services|admissions)\b/i, "education"],
  [/\b(design(er)?|ux|ui|user experience|user interface|creative director|art director|graphic|illustrator|visual|brand designer|interior design|architect(ure)? designer|animator|photographer|videographer)\b/i, "design"],
  [/\b(marketing|cmo|brand|growth|demand gen(eration)?|content|seo|sem|ppc|social media|communications|comms|public relations|pr|copywriter|digital marketing|advertising|campaign|community manager|events?|media buyer|product marketing|influencer)\b/i, "marketing"],
  [/\b(sales|cro|chief revenue|revenue|account executive|business development|bdr|sdr|account manager|key account|inside sales|outside sales|territory|channel|partnerships?|alliances|pre-?sales|sales engineer|solutions consultant|commercial|retail associate|merchandis(er|ing)|realtor|real estate agent|broker|loan officer|insurance agent|agent)\b/i, "sales"],
  [/\b(product (manager|owner|management|lead|director|head|analyst)|head of product|vp product|chief product|cpo|product)\b/i, "product"],
  [/\b(information technology|it|cio|ciso|chief information|system(s)? admin(istrator)?|sysadmin|network|infrastructure|helpdesk|security analyst|cyber ?security|information security|infosec|database admin(istrator)?|dba|technology manager|desktop support|it support)\b/i, "it"],
  [/\b(engineer(ing)?|developer|development|software|programmer|cto|chief technology|devops|sre|data scientist|data engineer|machine learning|ml|ai|architect|qa|quality assurance|tester|firmware|hardware|mechanical|electrical|civil|technical lead|tech lead|r&d|research and development|scientist|researcher|analyst programmer)\b/i, "engineering"],
  [/\b(operations|ops|coo|chief operating|logistics|supply chain|procurement|purchasing|buyer|warehouse|fulfil(l)?ment|facilities|manufacturing|production|plant|quality|safety|ehs|hse|project manager|program manager|pmo|office manager|administrator|administrative|admin|receptionist|executive assistant|assistant|dispatcher|driver|fleet|inventory|maintenance|technician|construction|foreman|superintendent|scheduler|planner|operator|chef|cook|restaurant|store manager|general manager)\b/i, "operations"],
];

/** The department a title belongs to; "other" for general management (CEO, founder, owner) and titles with no area. */
export function departmentOfTitle(title: string | null | undefined): Department | null {
  if (!title?.trim()) return null;
  for (const [re, d] of DEPARTMENT_RULES) if (re.test(title)) return d;
  return "other";
}
