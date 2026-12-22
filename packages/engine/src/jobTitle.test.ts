import { describe, expect, it } from "vitest";
import { jobIn, withoutCompany } from "./jobTitle.ts";

/** A title as typed, the job in it, and the post's place when it matters. "" where it can't be told, so the title is kept whole. */
const TITLES: [title: string, job: string, place?: string][] = [
  ["Dental receptionist", "Dental receptionist"], ["Senior plumber (m/w/d) – £40,000 a year | Larkfield", "Senior plumber"], ["C++ developer [remote]", "C++ developer"], ["Co-ordinator - Leeds", "Co-ordinator"], ["Plumber £18 per hour", "Plumber"],
  // The first part isn't the job.
  ["Remote – Data analyst", "Data analyst"], ["Now hiring – Barista", "Barista"], ["URGENT - Van driver", "Van driver"], ["Part-time - Barista", "Barista"], ["Leeds – Cook", "Cook", "Leeds"], ["Ref 12345 - Baker", "Baker"], ["Larkfield: Baker", "Baker"],
  ["Hybrid | Payroll officer", "Payroll officer"], ["Immediate start! – Forklift operator", "Forklift operator"], ["We're hiring: Pastry chef", "Pastry chef"], ["Vacancy: School caretaker", "School caretaker"], ["Full time – Night porter", "Night porter"], ["Job ID 88-204 | Lab technician", "Lab technician"],
  ["Bristol – Social worker – Permanent", "Social worker", "Bristol, UK"], ["Köln | Pflegefachkraft (m/w/d)", "Pflegefachkraft", "Köln"], ["WFH – Copywriter", "Copywriter"], ["#4471 Scaffolder", "Scaffolder"], ["Weekend – Lifeguard", "Lifeguard"], ["NEW! Beauty therapist", "Beauty therapist"], ["Larkfield Ltd – Joiner", "Joiner"],
  // What is said after the job.
  ["Baker, OTE £35,000", "Baker"], ["Baker, OTE", "Baker"], ["Sales executive - £28k basic, £50k OTE", "Sales executive"], ["Care assistant £12.60 p/h", "Care assistant"], ["Warehouse operative p/h", "Warehouse operative"], ["Delivery driver up to £15 per hour + bonus", "Delivery driver"], ["Chef de partie, competitive salary", "Chef de partie"],
  ["Nursery nurse – immediate start", "Nursery nurse"], ["Electrician wanted", "Electrician"], ["Looking for a gardener", "gardener"], ["Accountant at Larkfield", "Accountant"], ["Cleaner @ Larkfield", "Cleaner"], ["Barista, Leeds", "Barista", "Leeds"], ["Florist in Leeds", "Florist", "Leeds"], ["2 x Kitchen porter", "Kitchen porter"],
  ["Baker（Leeds）", "Baker"], ["【Urgent】Translator", "Translator"], ["Welder (nights", "Welder"], ["Buyer // Home & garden", "Buyer"], ["🚚 HGV driver 🚚", "HGV driver"], ["Serveur / Serveuse (H/F)", "Serveur / Serveuse"], ["Baker- Leeds", "Baker"],
  ["HGV Class 1 Driver – Tramping – £850pw", "HGV Class 1 Driver"], ["Warehouse Associate $18/hr Hiring Immediately", "Warehouse Associate"], ["Tutor, £25-30 per hour, online", "Tutor, online"], ["Kok gezocht – 32 uur", "Kok"], ["Trainee – Quantity surveyor", "Quantity surveyor"], ["London – Senior product designer – Hybrid", "Senior product designer"],
  ["Contract - DevOps engineer - 6 months", "DevOps engineer"], ["Vollzeit: Bäcker (m/w/d)", "Bäcker"], ["Registered nurse (RN) - Nights - $5,000 sign-on bonus", "Registered nurse"], ["Cleaner – 10 hours per week – Hull", "Cleaner"],
  // Kept as they are: part of the job.
  ["Senior nurse, part-time", "Senior nurse, part-time"], ["Front-end developer", "Front-end developer"], ["Google Ads specialist", "Google Ads specialist"], ["Basic life support trainer", "Basic life support trainer"], ["Head of new business", "Head of new business"], ["Hiring manager", "Hiring manager"], ["Remote sensing scientist", "Remote sensing scientist"],
  ["Women's health physiotherapist", "Women's health physiotherapist"], ["Level 3 childcare practitioner", "Level 3 childcare practitioner"], ["Night shift supervisor", "Night shift supervisor"], ["R&D engineer", "R&D engineer"], ["Boiler wizard", "Boiler wizard"], ["24/7 support agent", "24/7 support agent"], ["Pre- and post-natal instructor", "Pre- and post-natal instructor"],
  // Two parts, and the later one is the job, or nobody can tell.
  ["Kitchen – Sous chef", "Sous chef"], ["Marketing | Intern", "Intern"], ["Manchester – Plasterer", "Plasterer"], ["Dental surgery – Weekend rota", ""], ["Koch – Restaurant Adler", "Koch"], ["Blue Lagoon – Summer 2026", ""], ["(£20k)", ""], ["Now hiring!", ""], ["", ""], ["🚀", ""],
];

describe("jobIn", () => {
  it("covers titles nobody picked for it", () => { expect(TITLES.length).toBeGreaterThanOrEqual(70); });
  for (const [title, job, place] of TITLES) it(title || "nothing", () => { expect(jobIn(title, "Larkfield", place)).toBe(job); });
  it("is quick on a hostile title", () => {
    const at = performance.now();
    for (const t of ["(".repeat(20_000), " - ".repeat(7000), "hiring ".repeat(3000), "m/w/".repeat(5000), "£1 ".repeat(7000), "a".repeat(20_000)]) jobIn(t, "Larkfield", "Leeds");
    expect(performance.now() - at).toBeLessThan(500);
  });
});

describe("withoutCompany", () => {
  it("keeps a word that says which kind of job it is", () => {
    for (const [said, company, left] of [["Night nurse", "Night Care Ltd", "Night nurse"], ["Kitchen porter", "Kitchen Group", "Kitchen porter"], ["Night nurse", "Night Ltd", "Night nurse"], ["Larkfield nurse", "Larkfield Care Ltd", "nurse"], ["Baker, Larkfield Ltd", "Larkfield Ltd", "Baker"], ["Nurse at Night Care", "Night Care Ltd", "Nurse"], ["Baker at Larkfield", "Larkfield Ltd", "Baker"], ["Baker for Larkfield Ltd", "Larkfield Ltd", "Baker"], ["Baker with Larkfield", "Larkfield", "Baker"], ["Baker @ Larkfield", "Larkfield", "Baker"], ["Baker @Larkfield", "Larkfield", "Baker"], ["Baker – at Larkfield", "Larkfield", "Baker"], ["Baker – Larkfield", "Larkfield", "Baker"], ["Baker at Larkfield, Leeds", "Larkfield", "Baker, Leeds"], ["Care for Larkfield patients", "Larkfield", "Care for patients"], ["Baker to look at", "Larkfield", "Baker to look at"]] as const) expect(withoutCompany(said, company, "We look after people."), said).toBe(left);
  });
});
