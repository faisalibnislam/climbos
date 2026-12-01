import { departmentOfTitle, seniorityOfTitle, type Department, type Seniority } from "../clean/titles";
import type { LocalModels } from "./types";
import { nearest } from "./vectors";

// Titles the rules can't place (stage 2b): the rules in clean/titles.ts run
// first; a title with no department ("other") goes to the nearest labelled
// title by e5 similarity, and below the threshold it stays as the rules left
// it. The labelled set (~3,000 titles) is built from the same seniority and
// department vocabulary as the rules, plus common titles in other languages.

export type TitleLabel = { title: string; seniority: Seniority; department: Department };

type Area = { dept: Department; areas: string[]; roles: string[]; chiefs: string[] };

const VOCAB: Area[] = [
  {
    dept: "sales",
    areas: ["Sales", "Business Development", "Partnerships", "Revenue", "Commercial", "Key Accounts", "Channel Sales", "Enterprise Sales", "Inside Sales", "New Business", "Sales Operations"],
    roles: ["Account Executive", "Sales Representative", "Business Development Representative", "Sales Development Representative", "Sales Consultant", "Sales Engineer", "Sales Associate", "Sales Agent", "Estimator", "Leasing Agent", "Real Estate Agent", "Broker", "Insurance Agent"],
    chiefs: ["Chief Revenue Officer", "Chief Commercial Officer", "Chief Sales Officer", "Chief Business Officer"],
  },
  {
    dept: "marketing",
    areas: ["Marketing", "Brand", "Communications", "Content", "Growth", "Digital Marketing", "Product Marketing", "Demand Generation", "Public Relations", "Social Media", "SEO", "Events", "Community", "Corporate Affairs"],
    roles: ["Marketing Specialist", "Content Writer", "Copywriter", "Social Media Specialist", "SEO Specialist", "Marketing Executive", "Brand Strategist", "Communications Specialist", "PR Specialist", "Community Manager", "Content Creator", "Editor", "Journalist"],
    chiefs: ["Chief Marketing Officer", "Chief Communications Officer", "Chief Brand Officer", "Chief Growth Officer"],
  },
  {
    dept: "engineering",
    areas: ["Engineering", "Software Engineering", "Platform", "Infrastructure", "Mechanical Engineering", "Civil Engineering", "Electrical Engineering", "Data Engineering", "Quality Assurance", "Research and Development", "Hardware", "Systems Engineering", "Structural Engineering", "Machine Learning", "AI"],
    roles: ["Software Engineer", "Software Developer", "Developer", "Frontend Developer", "Backend Developer", "Full Stack Developer", "Mobile Developer", "DevOps Engineer", "Site Reliability Engineer", "QA Engineer", "Test Engineer", "Mechanical Engineer", "Civil Engineer", "Electrical Engineer", "Structural Engineer", "Data Engineer", "Machine Learning Engineer", "Data Scientist", "Research Scientist", "Embedded Engineer", "Process Engineer", "Project Engineer", "Programmer", "Engineer"],
    chiefs: ["Chief Technology Officer", "Chief Scientist", "Chief Engineer", "Chief AI Officer"],
  },
  {
    dept: "product",
    areas: ["Product", "Product Management", "Product Strategy"],
    roles: ["Product Owner", "Product Analyst", "Product Specialist"],
    chiefs: ["Chief Product Officer"],
  },
  {
    dept: "design",
    areas: ["Design", "UX", "User Experience", "Creative", "Brand Design", "Architecture", "Interior Design"],
    roles: ["Designer", "Graphic Designer", "UX Designer", "UI Designer", "Product Designer", "Interior Designer", "Architect", "Illustrator", "Animator", "Photographer", "Videographer", "Landscape Architect", "Urban Planner", "Visualiser"],
    chiefs: ["Chief Design Officer", "Chief Creative Officer"],
  },
  {
    dept: "operations",
    areas: ["Operations", "Project Management", "Program Management", "Supply Chain", "Logistics", "Procurement", "Facilities", "Production", "Manufacturing", "Quality", "Office Management", "Administration", "Strategy", "Construction", "Field Operations", "Property Management"],
    roles: ["Operations Specialist", "Project Coordinator", "Office Administrator", "Administrator", "Logistics Coordinator", "Buyer", "Planner", "Technician", "Foreman", "Electrician", "Plumber", "Carpenter", "Driver", "Warehouse Operative", "Site Supervisor", "Receptionist", "Project Manager", "Office Manager", "Installer", "Roofer", "HVAC Technician", "Chef", "Sous Chef", "Server", "Bartender", "Housekeeper", "Concierge", "Analyst", "Consultant", "Strategy Consultant", "Management Consultant"],
    chiefs: ["Chief Operating Officer", "Chief Strategy Officer", "Chief Administrative Officer"],
  },
  {
    dept: "finance",
    areas: ["Finance", "Accounting", "Tax", "Audit", "Treasury", "Financial Planning and Analysis", "Payroll", "Investor Relations", "Investments", "Corporate Finance", "Wealth Management", "Private Equity", "Venture Capital"],
    roles: ["Accountant", "Financial Analyst", "Bookkeeper", "Tax Advisor", "Auditor", "Controller", "Accounts Payable Clerk", "Investment Analyst", "Actuary", "Chartered Accountant", "Financial Advisor", "Wealth Advisor", "Investor", "Venture Partner", "Investment Associate", "Portfolio Manager"],
    chiefs: ["Chief Financial Officer", "Chief Investment Officer", "Chief Accounting Officer"],
  },
  {
    dept: "human_resources",
    areas: ["Human Resources", "People", "Talent Acquisition", "Recruitment", "People Operations", "Learning and Development", "Compensation and Benefits", "Talent"],
    roles: ["Recruiter", "HR Generalist", "HR Business Partner", "Talent Acquisition Specialist", "People Partner", "HR Advisor", "Recruitment Consultant", "Headhunter", "Talent Partner"],
    chiefs: ["Chief People Officer", "Chief Human Resources Officer", "Chief Talent Officer"],
  },
  {
    dept: "information_technology",
    areas: ["IT", "Information Technology", "IT Infrastructure", "Information Security", "Cybersecurity", "Data", "Business Intelligence", "Systems", "Digital", "Technology"],
    roles: ["IT Support Specialist", "Systems Administrator", "Network Engineer", "IT Technician", "Security Analyst", "Database Administrator", "Help Desk Technician", "Data Analyst", "BI Analyst", "Solutions Architect", "IT Consultant"],
    chiefs: ["Chief Information Officer", "Chief Information Security Officer", "Chief Data Officer", "Chief Digital Officer"],
  },
  {
    dept: "customer_success",
    areas: ["Customer Success", "Customer Support", "Customer Service", "Client Services", "Customer Experience", "Account Management", "Client Relations", "Implementation", "Onboarding", "Guest Relations"],
    roles: ["Support Specialist", "Customer Service Representative", "Support Engineer", "Client Services Associate", "Implementation Specialist", "Customer Care Agent", "Account Manager", "Client Advisor", "Patient Coordinator", "Front Desk Coordinator"],
    chiefs: ["Chief Customer Officer", "Chief Experience Officer"],
  },
  {
    dept: "legal",
    areas: ["Legal", "Compliance", "Litigation", "Corporate Law", "Intellectual Property", "Contracts", "Regulatory Affairs", "Risk", "Employment Law", "Real Estate Law"],
    roles: ["Lawyer", "Attorney", "Solicitor", "Barrister", "Paralegal", "Legal Counsel", "Of Counsel", "Compliance Officer", "Legal Assistant", "Notary", "Trademark Attorney", "Patent Attorney", "Legal Secretary"],
    chiefs: ["General Counsel", "Chief Legal Officer", "Chief Compliance Officer", "Chief Risk Officer"],
  },
  {
    dept: "education",
    areas: ["Education", "Academics", "Curriculum", "Admissions", "Teaching and Learning", "Student Services", "Training"],
    roles: ["Teacher", "Lecturer", "Professor", "Tutor", "Instructor", "Teaching Assistant", "Trainer", "Coach", "Researcher", "Librarian"],
    chiefs: ["Chief Academic Officer", "Chief Education Officer"],
  },
  {
    dept: "medical",
    areas: ["Clinical", "Nursing", "Medical", "Patient Care", "Dental", "Pharmacy", "Veterinary", "Clinical Research"],
    roles: ["Physician", "Doctor", "Nurse", "Registered Nurse", "Dentist", "Dental Hygienist", "Dental Assistant", "Orthodontist", "Veterinarian", "Veterinary Technician", "Pharmacist", "Physiotherapist", "Therapist", "Psychologist", "Surgeon", "Optometrist", "Chiropractor", "Medical Assistant", "Paramedic", "Radiographer", "Midwife", "Nurse Practitioner", "Massage Therapist", "Hygienist", "Endodontist", "Periodontist", "Pediatric Dentist", "General Dentist", "Associate Dentist"],
    chiefs: ["Chief Medical Officer", "Chief Nursing Officer", "Chief Clinical Officer"],
  },
];

/** Executive titles, and common titles in other languages, written by hand. */
const EXTRA: [string, Seniority, Department][] = [
  ["Chief Executive Officer", "c_suite", "executive"], ["CEO", "c_suite", "executive"], ["President", "c_suite", "executive"], ["Managing Director", "c_suite", "executive"],
  ["General Manager", "director", "executive"], ["Founder", "founder", "executive"], ["Co-Founder", "founder", "executive"], ["Founder and CEO", "founder", "executive"],
  ["Owner", "owner", "executive"], ["Co-Owner", "owner", "executive"], ["Proprietor", "owner", "executive"], ["Chairman", "c_suite", "executive"], ["Chair of the Board", "c_suite", "executive"],
  ["Board Member", "c_suite", "executive"], ["Non-Executive Director", "c_suite", "executive"], ["Independent Director", "c_suite", "executive"], ["Executive Director", "c_suite", "executive"],
  ["Chief of Staff", "senior", "executive"], ["Managing Partner", "partner", "executive"], ["Partner", "partner", "executive"], ["Senior Partner", "partner", "executive"], ["Equity Partner", "partner", "executive"],
  ["Founding Partner", "founder", "executive"], ["General Partner", "c_suite", "executive"], ["Principal", "senior", "executive"], ["Country Manager", "director", "executive"], ["Regional Director", "director", "executive"],
  ["Vice Chairman", "c_suite", "executive"], ["Deputy CEO", "c_suite", "executive"], ["Group CEO", "c_suite", "executive"], ["Executive Chairman", "c_suite", "executive"], ["Trustee", "c_suite", "executive"],
  ["Senior Advisor", "senior", "other"], ["Advisor", "staff", "other"], ["Strategic Advisor", "senior", "other"], ["Advisory Board Member", "senior", "other"], ["Volunteer", "staff", "other"], ["Ambassador", "staff", "other"],
  // German, Austrian, Swiss
  ["Geschäftsführer", "c_suite", "executive"], ["Geschäftsführerin", "c_suite", "executive"], ["Inhaber", "owner", "executive"], ["Inhaberin", "owner", "executive"], ["Gründer", "founder", "executive"],
  ["Vorstand", "c_suite", "executive"], ["Vorstandsvorsitzender", "c_suite", "executive"], ["Aufsichtsrat", "c_suite", "executive"], ["Verwaltungsrat", "c_suite", "executive"], ["Prokurist", "director", "executive"],
  ["Abteilungsleiter", "head", "operations"], ["Teamleiter", "manager", "operations"], ["Projektleiter", "manager", "operations"], ["Vertriebsleiter", "head", "sales"], ["Leiter Vertrieb", "head", "sales"],
  ["Leiter Marketing", "head", "marketing"], ["Marketingleiterin", "head", "marketing"], ["Kaufmännischer Leiter", "head", "finance"], ["Technischer Leiter", "head", "engineering"], ["Steuerberater", "staff", "finance"],
  ["Steuerberaterin", "staff", "finance"], ["Wirtschaftsprüfer", "staff", "finance"], ["Buchhalterin", "staff", "finance"], ["Rechtsanwalt", "staff", "legal"], ["Rechtsanwältin", "staff", "legal"], ["Fachanwalt", "senior", "legal"],
  ["Softwareentwickler", "staff", "engineering"], ["Entwicklerin", "staff", "engineering"], ["Ingenieur", "staff", "engineering"], ["Architektin", "staff", "design"], ["Personalreferentin", "staff", "human_resources"],
  ["Kundenberater", "staff", "customer_success"], ["Auszubildender", "intern", "other"], ["Werkstudent", "intern", "other"], ["Assistenz der Geschäftsführung", "entry", "executive"], ["Office Managerin", "manager", "operations"],
  // French
  ["Directeur Général", "c_suite", "executive"], ["Directrice Générale", "c_suite", "executive"], ["Président-Directeur Général", "c_suite", "executive"], ["Gérant", "c_suite", "executive"], ["Fondateur", "founder", "executive"],
  ["Fondatrice", "founder", "executive"], ["Associé", "partner", "executive"], ["Associée", "partner", "executive"], ["Directeur commercial", "director", "sales"], ["Directrice marketing", "director", "marketing"],
  ["Directeur financier", "director", "finance"], ["Directeur technique", "director", "engineering"], ["Responsable des ressources humaines", "manager", "human_resources"], ["Chef de projet", "manager", "operations"],
  ["Avocat", "staff", "legal"], ["Avocate", "staff", "legal"], ["Avocat associé", "partner", "legal"], ["Expert-comptable", "staff", "finance"], ["Comptable", "staff", "finance"], ["Développeur", "staff", "engineering"],
  ["Ingénieur", "staff", "engineering"], ["Chargée de communication", "staff", "marketing"], ["Commercial", "staff", "sales"], ["Stagiaire", "intern", "other"], ["Vigneron", "staff", "operations"], ["Chef de cave", "head", "operations"],
  // Spanish
  ["Director General", "c_suite", "executive"], ["Directora General", "c_suite", "executive"], ["Socio Director", "partner", "executive"], ["Socio", "partner", "executive"], ["Socia", "partner", "executive"],
  ["Fundador", "founder", "executive"], ["Fundadora", "founder", "executive"], ["Director Comercial", "director", "sales"], ["Directora de Marketing", "director", "marketing"], ["Director Financiero", "director", "finance"],
  ["Jefe de Proyecto", "manager", "operations"], ["Abogado", "staff", "legal"], ["Abogada", "staff", "legal"], ["Asociado", "entry", "legal"], ["Contador", "staff", "finance"], ["Desarrollador", "staff", "engineering"],
  ["Enólogo", "senior", "operations"], ["Gerente", "manager", "operations"], ["Gerente General", "c_suite", "executive"], ["Consejero Delegado", "c_suite", "executive"], ["Becario", "intern", "other"],
  // Italian and Portuguese
  ["Amministratore Delegato", "c_suite", "executive"], ["Presidente", "c_suite", "executive"], ["Fondatore", "founder", "executive"], ["Avvocato", "staff", "legal"], ["Socio fondatore", "founder", "executive"],
  ["Responsabile commerciale", "manager", "sales"], ["Commercialista", "staff", "finance"], ["Diretor Geral", "c_suite", "executive"], ["Diretora Executiva", "c_suite", "executive"], ["Advogado", "staff", "legal"],
  ["Advogada", "staff", "legal"], ["Sócio", "partner", "executive"], ["Sócia", "partner", "executive"], ["Engenheiro", "staff", "engineering"], ["Gerente de Projetos", "manager", "operations"],
  // Dutch and Nordic
  ["Directeur-eigenaar", "owner", "executive"], ["Algemeen directeur", "c_suite", "executive"], ["Oprichter", "founder", "executive"], ["Eigenaar", "owner", "executive"], ["Advocaat", "staff", "legal"],
  ["Accountmanager", "staff", "sales"], ["Projectleider", "manager", "operations"], ["Verkställande direktör", "c_suite", "executive"], ["VD", "c_suite", "executive"], ["Grundare", "founder", "executive"],
  ["Administrerende direktør", "c_suite", "executive"], ["Daglig leder", "c_suite", "executive"], ["Toimitusjohtaja", "c_suite", "executive"], ["Perustaja", "founder", "executive"], ["Partner og advokat", "partner", "legal"],
  ["Udvikler", "staff", "engineering"], ["Utvecklare", "staff", "engineering"], ["Konsult", "staff", "operations"], ["Rådgiver", "staff", "operations"], ["Säljchef", "head", "sales"],
];

/** The labelled title set: every area at every level, every role at every level, and the hand-written extras. */
export function labelledTitles(): TitleLabel[] {
  const out = new Map<string, TitleLabel>();
  const add = (title: string, seniority: Seniority, department: Department) => {
    const k = title.toLowerCase();
    if (!out.has(k)) out.set(k, { title, seniority, department });
  };
  for (const [t, s, d] of EXTRA) add(t, s, d);
  for (const v of VOCAB) {
    for (const c of v.chiefs) add(c, "c_suite", v.dept);
    for (const a of v.areas) {
      add(`VP of ${a}`, "vp", v.dept);
      add(`Vice President, ${a}`, "vp", v.dept);
      add(`SVP ${a}`, "vp", v.dept);
      add(`EVP, ${a}`, "vp", v.dept);
      add(`Head of ${a}`, "head", v.dept);
      add(`Global Head of ${a}`, "head", v.dept);
      add(`${a} Director`, "director", v.dept);
      add(`Director of ${a}`, "director", v.dept);
      add(`Senior Director, ${a}`, "director", v.dept);
      add(`Associate Director, ${a}`, "director", v.dept);
      add(`${a} Manager`, "manager", v.dept);
      add(`Senior ${a} Manager`, "manager", v.dept);
      add(`${a} Team Lead`, "manager", v.dept);
      add(`${a} Supervisor`, "manager", v.dept);
      add(`${a} Lead`, "senior", v.dept);
      add(`${a} Specialist`, "staff", v.dept);
      add(`${a} Coordinator`, "entry", v.dept);
      add(`${a} Assistant`, "entry", v.dept);
      add(`${a} Associate`, "entry", v.dept);
      add(`${a} Intern`, "intern", v.dept);
      add(`${a} Officer`, "staff", v.dept);
      add(`${a} Executive`, "staff", v.dept);
    }
    for (const r of v.roles) {
      const base = seniorityOfTitle(r) ?? "staff";
      add(r, base === "manager" || base === "senior" || base === "entry" ? base : "staff", v.dept);
      add(`Senior ${r}`, "senior", v.dept);
      add(`Lead ${r}`, "senior", v.dept);
      add(`Principal ${r}`, "senior", v.dept);
      add(`Junior ${r}`, "entry", v.dept);
      add(`Trainee ${r}`, "intern", v.dept);
      add(`${r} II`, "staff", v.dept);
      add(`Head ${r}`, "head", v.dept);
    }
  }
  return [...out.values()];
}

/** The contact's level (names.ts: owner, director, manager, staff) for a title-rules level. */
export function contactSeniority(s: Seniority | null): "owner" | "director" | "manager" | "staff" | null {
  if (!s) return null;
  if (s === "owner" || s === "founder" || s === "partner") return "owner";
  if (s === "c_suite" || s === "vp" || s === "head" || s === "director") return "director";
  if (s === "manager") return "manager";
  return "staff";
}

export type TitleVerdict = { seniority: Seniority | null; department: Department | null; source: "rules" | "e5"; nearest?: string; score?: number };

/**
 * e5 similarities sit high (0.7 to 1.0). The department is taken from the nearest title at 0.85 or more, the level
 * only at 0.9 or more (it hurt below that). Set on the quality gate's tuning half (2026-12-01); see evaluate.ts.
 */
export const TITLE_THRESHOLD = 0.85;
export const TITLE_SENIORITY_THRESHOLD = 0.9;

/** The rules' answer for a title (department null when no rule matched). */
export function rulesTitle(title: string): { seniority: Seniority | null; department: Department | null } {
  const t = title.trim();
  if (!t) return { seniority: null, department: null };
  const dept = departmentOfTitle(t);
  return { seniority: seniorityOfTitle(t), department: dept === "other" ? null : dept };
}

/**
 * Titles through the rules, then the unmatched ones (no department) through the
 * nearest labelled title. The model also sets the seniority when the rules
 * found no level word ("staff" by default).
 */
export class TitleClassifier {
  private labels: TitleLabel[] = labelledTitles();
  private vectors: number[][] | null = null;
  constructor(private models: LocalModels, private threshold = TITLE_THRESHOLD, private seniorityThreshold = Math.max(threshold, TITLE_SENIORITY_THRESHOLD)) {}

  get size() {
    return this.labels.length;
  }

  private async ready(): Promise<number[][]> {
    this.vectors ??= await this.models.embed(this.labels.map((l) => `query: ${l.title}`));
    return this.vectors;
  }

  async classify(titles: string[]): Promise<TitleVerdict[]> {
    const out: TitleVerdict[] = titles.map((t) => ({ ...rulesTitle(t), source: "rules" as const }));
    const todo = titles.map((t, i) => ({ t: t.trim(), i })).filter(({ t, i }) => t && !out[i]!.department);
    if (!todo.length || !this.models.has.embed) return out;
    const vectors = await this.ready();
    const asked = await this.models.embed(todo.map(({ t }) => `query: ${t}`));
    todo.forEach(({ i }, n) => {
      const [best] = nearest(asked[n]!, vectors, 1);
      if (!best || best.score < this.threshold) return;
      const label = this.labels[best.index]!;
      const rules = out[i]!;
      out[i] = {
        department: label.department,
        seniority: (!rules.seniority || rules.seniority === "staff") && best.score >= this.seniorityThreshold ? label.seniority : rules.seniority,
        source: "e5",
        nearest: label.title,
        score: Math.round(best.score * 1000) / 1000,
      };
    });
    return out;
  }
}
