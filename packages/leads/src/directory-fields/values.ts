// Seniority and department columns (Apollo's person_seniority and
// person_functions, a CRM's "Level" or "Function") to climbOS's standard
// values, reusing the Directory clean-up's title rules for anything that isn't
// already a standard value: "entry" -> Entry level, "c_suite" -> C-suite,
// "human_resources" -> People and HR, "Vice President" -> Vice president.

import {
  DEPARTMENT_LABELS,
  DEPARTMENTS,
  departmentOfTitle,
  SENIORITIES,
  SENIORITY_LABELS,
  seniorityOfTitle,
  type Department,
  type Seniority,
} from "../clean/titles";

const key = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const SENIORITY_WORDS: Record<string, Seniority> = {
  "c suite": "c_suite", "c level": "c_suite", csuite: "c_suite", cxo: "c_suite", executive: "c_suite", exec: "c_suite", chief: "c_suite",
  "vice president": "vp", "vp level": "vp", "senior vice president": "vp", svp: "vp", evp: "vp",
  "head of": "head", "director level": "director", directors: "director", "manager level": "manager", management: "manager", managers: "manager",
  "individual contributor": "staff", contributor: "staff", ic: "staff", "non manager": "staff", "mid level": "staff", mid: "staff", employee: "staff", staff: "staff",
  "entry level": "entry", junior: "entry", jr: "entry", associate: "entry", graduate: "entry", trainee: "intern", internship: "intern", student: "intern",
  "owner founder": "founder", "co founder": "founder", cofounder: "founder", proprietor: "owner", "business owner": "owner", partners: "partner", principal: "senior", lead: "senior",
};

const DEPARTMENT_WORDS: Record<string, Department> = {
  "c suite": "executive", executives: "executive", leadership: "executive", management: "executive", "general management": "executive", entrepreneurship: "executive", founder: "executive",
  "human resources": "human_resources", hr: "human_resources", people: "human_resources", talent: "human_resources", recruiting: "human_resources", "people and hr": "human_resources",
  "information technology": "information_technology", it: "information_technology", "it and security": "information_technology", security: "information_technology",
  "customer service": "customer_success", support: "customer_success", "customer support": "customer_success", "customer success": "customer_success", "client services": "customer_success",
  "product management": "product", product: "product", design: "design", "arts and design": "design", creative: "design", ux: "design",
  "media and communication": "marketing", "media and commmunication": "marketing", communications: "marketing", "public relations": "marketing", pr: "marketing", "marketing and advertising": "marketing",
  "business development": "sales", "sales and business development": "sales", "account management": "sales", partnerships: "sales", revenue: "sales",
  accounting: "finance", "finance and accounting": "finance", "financial services": "finance", investment: "finance",
  "data science": "engineering", data: "engineering", "research and development": "engineering", research: "engineering", "r d": "engineering", "software development": "engineering", technical: "engineering",
  "medical health": "medical", "medical and health": "medical", healthcare: "medical", "health care": "medical", clinical: "medical",
  education: "education", teaching: "education", academic: "education",
  administrative: "operations", administration: "operations", "program and project management": "operations", "project management": "operations", consulting: "operations",
  "supply chain": "operations", logistics: "operations", purchasing: "operations", procurement: "operations", "real estate": "operations", "military and protective services": "other",
  "community and social services": "other", quality: "operations", "quality assurance": "engineering", legal: "legal", compliance: "legal",
};

/** The parts of a multi-value cell: "['sales', 'marketing']", "sales; marketing", "sales|marketing". */
function partsOf(raw: string): string[] {
  let s = raw.trim();
  if (s.startsWith("[")) {
    try {
      const j = JSON.parse(s.replace(/'/g, '"')) as unknown;
      if (Array.isArray(j)) return j.map(String).filter(Boolean);
    } catch {
      s = s.replace(/^\[|\]$/g, "");
    }
  }
  return s.split(/\s*[;|,/]\s*/).map((x) => x.replace(/^["']|["']$/g, "").trim()).filter(Boolean);
}

/** A seniority cell to a standard value (the first part that maps), or null. */
export function mapSeniorityValue(raw: string | null | undefined, opts: { strict?: boolean } = {}): Seniority | null {
  if (!raw) return null;
  for (const part of partsOf(raw)) {
    const k = key(part);
    if (!k) continue;
    const underscored = k.replace(/ /g, "_");
    if ((SENIORITIES as readonly string[]).includes(underscored)) return underscored as Seniority;
    const byLabel = SENIORITIES.find((s) => key(SENIORITY_LABELS[s]) === k);
    if (byLabel) return byLabel;
    if (SENIORITY_WORDS[k]) return SENIORITY_WORDS[k]!;
    if (opts.strict) continue;
    // Anything else through the title rules ("Senior Manager" -> manager); their fallback "staff" isn't a match here.
    const t = seniorityOfTitle(part);
    if (t && t !== "staff") return t;
  }
  return null;
}

/** A department or function cell to a standard department (the first part that maps), or null. */
export function mapDepartmentValue(raw: string | null | undefined, opts: { strict?: boolean } = {}): Department | null {
  if (!raw) return null;
  for (const part of partsOf(raw)) {
    const k = key(part);
    if (!k) continue;
    const underscored = k.replace(/ /g, "_");
    if ((DEPARTMENTS as readonly string[]).includes(underscored) && underscored !== "other") return underscored as Department;
    const byLabel = DEPARTMENTS.find((d) => d !== "other" && key(DEPARTMENT_LABELS[d]) === k);
    if (byLabel) return byLabel;
    if (DEPARTMENT_WORDS[k]) return DEPARTMENT_WORDS[k]!;
    if (opts.strict) continue;
    const t = departmentOfTitle(part);
    if (t && t !== "other") return t;
  }
  return null;
}
