//! The labelled sets the e5 steps compare with (packages/leads/src/models/titles.ts labelledTitles and
//! models/industries.ts industryDescriptions), and models/vectors.ts nearest().

use std::collections::{HashMap, HashSet};

use crate::clean::industries::{norm, singular};
use crate::clean::js::{lower, trim};
use crate::clean::tables::tables;
use crate::clean::titles::seniority_of_title;

/// A labelled title: its level and department.
#[derive(Clone, Debug, PartialEq)]
pub struct TitleLabel {
    pub title: String,
    pub seniority: &'static str,
    pub department: &'static str,
}

struct Area {
    dept: &'static str,
    areas: &'static [&'static str],
    roles: &'static [&'static str],
    chiefs: &'static [&'static str],
}

const VOCAB: &[Area] = &[
    Area {
        dept: "sales",
        areas: &["Sales", "Business Development", "Partnerships", "Revenue", "Commercial", "Key Accounts", "Channel Sales", "Enterprise Sales", "Inside Sales", "New Business", "Sales Operations"],
        roles: &["Account Executive", "Sales Representative", "Business Development Representative", "Sales Development Representative", "Sales Consultant", "Sales Engineer", "Sales Associate", "Sales Agent", "Estimator", "Leasing Agent", "Real Estate Agent", "Broker", "Insurance Agent"],
        chiefs: &["Chief Revenue Officer", "Chief Commercial Officer", "Chief Sales Officer", "Chief Business Officer"],
    },
    Area {
        dept: "marketing",
        areas: &["Marketing", "Brand", "Communications", "Content", "Growth", "Digital Marketing", "Product Marketing", "Demand Generation", "Public Relations", "Social Media", "SEO", "Events", "Community", "Corporate Affairs"],
        roles: &["Marketing Specialist", "Content Writer", "Copywriter", "Social Media Specialist", "SEO Specialist", "Marketing Executive", "Brand Strategist", "Communications Specialist", "PR Specialist", "Community Manager", "Content Creator", "Editor", "Journalist"],
        chiefs: &["Chief Marketing Officer", "Chief Communications Officer", "Chief Brand Officer", "Chief Growth Officer"],
    },
    Area {
        dept: "engineering",
        areas: &["Engineering", "Software Engineering", "Platform", "Infrastructure", "Mechanical Engineering", "Civil Engineering", "Electrical Engineering", "Data Engineering", "Quality Assurance", "Research and Development", "Hardware", "Systems Engineering", "Structural Engineering", "Machine Learning", "AI"],
        roles: &["Software Engineer", "Software Developer", "Developer", "Frontend Developer", "Backend Developer", "Full Stack Developer", "Mobile Developer", "DevOps Engineer", "Site Reliability Engineer", "QA Engineer", "Test Engineer", "Mechanical Engineer", "Civil Engineer", "Electrical Engineer", "Structural Engineer", "Data Engineer", "Machine Learning Engineer", "Data Scientist", "Research Scientist", "Embedded Engineer", "Process Engineer", "Project Engineer", "Programmer", "Engineer"],
        chiefs: &["Chief Technology Officer", "Chief Scientist", "Chief Engineer", "Chief AI Officer"],
    },
    Area {
        dept: "product",
        areas: &["Product", "Product Management", "Product Strategy"],
        roles: &["Product Owner", "Product Analyst", "Product Specialist"],
        chiefs: &["Chief Product Officer"],
    },
    Area {
        dept: "design",
        areas: &["Design", "UX", "User Experience", "Creative", "Brand Design", "Architecture", "Interior Design"],
        roles: &["Designer", "Graphic Designer", "UX Designer", "UI Designer", "Product Designer", "Interior Designer", "Architect", "Illustrator", "Animator", "Photographer", "Videographer", "Landscape Architect", "Urban Planner", "Visualiser"],
        chiefs: &["Chief Design Officer", "Chief Creative Officer"],
    },
    Area {
        dept: "operations",
        areas: &["Operations", "Project Management", "Program Management", "Supply Chain", "Logistics", "Procurement", "Facilities", "Production", "Manufacturing", "Quality", "Office Management", "Administration", "Strategy", "Construction", "Field Operations", "Property Management"],
        roles: &["Operations Specialist", "Project Coordinator", "Office Administrator", "Administrator", "Logistics Coordinator", "Buyer", "Planner", "Technician", "Foreman", "Electrician", "Plumber", "Carpenter", "Driver", "Warehouse Operative", "Site Supervisor", "Receptionist", "Project Manager", "Office Manager", "Installer", "Roofer", "HVAC Technician", "Chef", "Sous Chef", "Server", "Bartender", "Housekeeper", "Concierge", "Analyst", "Consultant", "Strategy Consultant", "Management Consultant"],
        chiefs: &["Chief Operating Officer", "Chief Strategy Officer", "Chief Administrative Officer"],
    },
    Area {
        dept: "finance",
        areas: &["Finance", "Accounting", "Tax", "Audit", "Treasury", "Financial Planning and Analysis", "Payroll", "Investor Relations", "Investments", "Corporate Finance", "Wealth Management", "Private Equity", "Venture Capital"],
        roles: &["Accountant", "Financial Analyst", "Bookkeeper", "Tax Advisor", "Auditor", "Controller", "Accounts Payable Clerk", "Investment Analyst", "Actuary", "Chartered Accountant", "Financial Advisor", "Wealth Advisor", "Investor", "Venture Partner", "Investment Associate", "Portfolio Manager"],
        chiefs: &["Chief Financial Officer", "Chief Investment Officer", "Chief Accounting Officer"],
    },
    Area {
        dept: "human_resources",
        areas: &["Human Resources", "People", "Talent Acquisition", "Recruitment", "People Operations", "Learning and Development", "Compensation and Benefits", "Talent"],
        roles: &["Recruiter", "HR Generalist", "HR Business Partner", "Talent Acquisition Specialist", "People Partner", "HR Advisor", "Recruitment Consultant", "Headhunter", "Talent Partner"],
        chiefs: &["Chief People Officer", "Chief Human Resources Officer", "Chief Talent Officer"],
    },
    Area {
        dept: "information_technology",
        areas: &["IT", "Information Technology", "IT Infrastructure", "Information Security", "Cybersecurity", "Data", "Business Intelligence", "Systems", "Digital", "Technology"],
        roles: &["IT Support Specialist", "Systems Administrator", "Network Engineer", "IT Technician", "Security Analyst", "Database Administrator", "Help Desk Technician", "Data Analyst", "BI Analyst", "Solutions Architect", "IT Consultant"],
        chiefs: &["Chief Information Officer", "Chief Information Security Officer", "Chief Data Officer", "Chief Digital Officer"],
    },
    Area {
        dept: "customer_success",
        areas: &["Customer Success", "Customer Support", "Customer Service", "Client Services", "Customer Experience", "Account Management", "Client Relations", "Implementation", "Onboarding", "Guest Relations"],
        roles: &["Support Specialist", "Customer Service Representative", "Support Engineer", "Client Services Associate", "Implementation Specialist", "Customer Care Agent", "Account Manager", "Client Advisor", "Patient Coordinator", "Front Desk Coordinator"],
        chiefs: &["Chief Customer Officer", "Chief Experience Officer"],
    },
    Area {
        dept: "legal",
        areas: &["Legal", "Compliance", "Litigation", "Corporate Law", "Intellectual Property", "Contracts", "Regulatory Affairs", "Risk", "Employment Law", "Real Estate Law"],
        roles: &["Lawyer", "Attorney", "Solicitor", "Barrister", "Paralegal", "Legal Counsel", "Of Counsel", "Compliance Officer", "Legal Assistant", "Notary", "Trademark Attorney", "Patent Attorney", "Legal Secretary"],
        chiefs: &["General Counsel", "Chief Legal Officer", "Chief Compliance Officer", "Chief Risk Officer"],
    },
    Area {
        dept: "education",
        areas: &["Education", "Academics", "Curriculum", "Admissions", "Teaching and Learning", "Student Services", "Training"],
        roles: &["Teacher", "Lecturer", "Professor", "Tutor", "Instructor", "Teaching Assistant", "Trainer", "Coach", "Researcher", "Librarian"],
        chiefs: &["Chief Academic Officer", "Chief Education Officer"],
    },
    Area {
        dept: "medical",
        areas: &["Clinical", "Nursing", "Medical", "Patient Care", "Dental", "Pharmacy", "Veterinary", "Clinical Research"],
        roles: &["Physician", "Doctor", "Nurse", "Registered Nurse", "Dentist", "Dental Hygienist", "Dental Assistant", "Orthodontist", "Veterinarian", "Veterinary Technician", "Pharmacist", "Physiotherapist", "Therapist", "Psychologist", "Surgeon", "Optometrist", "Chiropractor", "Medical Assistant", "Paramedic", "Radiographer", "Midwife", "Nurse Practitioner", "Massage Therapist", "Hygienist", "Endodontist", "Periodontist", "Pediatric Dentist", "General Dentist", "Associate Dentist"],
        chiefs: &["Chief Medical Officer", "Chief Nursing Officer", "Chief Clinical Officer"],
    },
];

/// Executive titles, and common titles in other languages, written by hand.
const EXTRA: &[(&str, &str, &str)] = &[
    ("Chief Executive Officer", "c_suite", "executive"), ("CEO", "c_suite", "executive"), ("President", "c_suite", "executive"),
    ("Managing Director", "c_suite", "executive"), ("General Manager", "director", "executive"), ("Founder", "founder", "executive"),
    ("Co-Founder", "founder", "executive"), ("Founder and CEO", "founder", "executive"), ("Owner", "owner", "executive"),
    ("Co-Owner", "owner", "executive"), ("Proprietor", "owner", "executive"), ("Chairman", "c_suite", "executive"),
    ("Chair of the Board", "c_suite", "executive"), ("Board Member", "c_suite", "executive"), ("Non-Executive Director", "c_suite", "executive"),
    ("Independent Director", "c_suite", "executive"), ("Executive Director", "c_suite", "executive"), ("Chief of Staff", "senior", "executive"),
    ("Managing Partner", "partner", "executive"), ("Partner", "partner", "executive"), ("Senior Partner", "partner", "executive"),
    ("Equity Partner", "partner", "executive"), ("Founding Partner", "founder", "executive"), ("General Partner", "c_suite", "executive"),
    ("Principal", "senior", "executive"), ("Country Manager", "director", "executive"), ("Regional Director", "director", "executive"),
    ("Vice Chairman", "c_suite", "executive"), ("Deputy CEO", "c_suite", "executive"), ("Group CEO", "c_suite", "executive"),
    ("Executive Chairman", "c_suite", "executive"), ("Trustee", "c_suite", "executive"), ("Senior Advisor", "senior", "other"),
    ("Advisor", "staff", "other"), ("Strategic Advisor", "senior", "other"), ("Advisory Board Member", "senior", "other"),
    ("Volunteer", "staff", "other"), ("Ambassador", "staff", "other"), ("Geschäftsführer", "c_suite", "executive"),
    ("Geschäftsführerin", "c_suite", "executive"), ("Inhaber", "owner", "executive"), ("Inhaberin", "owner", "executive"),
    ("Gründer", "founder", "executive"), ("Vorstand", "c_suite", "executive"), ("Vorstandsvorsitzender", "c_suite", "executive"),
    ("Aufsichtsrat", "c_suite", "executive"), ("Verwaltungsrat", "c_suite", "executive"), ("Prokurist", "director", "executive"),
    ("Abteilungsleiter", "head", "operations"), ("Teamleiter", "manager", "operations"), ("Projektleiter", "manager", "operations"),
    ("Vertriebsleiter", "head", "sales"), ("Leiter Vertrieb", "head", "sales"), ("Leiter Marketing", "head", "marketing"),
    ("Marketingleiterin", "head", "marketing"), ("Kaufmännischer Leiter", "head", "finance"), ("Technischer Leiter", "head", "engineering"),
    ("Steuerberater", "staff", "finance"), ("Steuerberaterin", "staff", "finance"), ("Wirtschaftsprüfer", "staff", "finance"),
    ("Buchhalterin", "staff", "finance"), ("Rechtsanwalt", "staff", "legal"), ("Rechtsanwältin", "staff", "legal"), ("Fachanwalt", "senior", "legal"),
    ("Softwareentwickler", "staff", "engineering"), ("Entwicklerin", "staff", "engineering"), ("Ingenieur", "staff", "engineering"),
    ("Architektin", "staff", "design"), ("Personalreferentin", "staff", "human_resources"), ("Kundenberater", "staff", "customer_success"),
    ("Auszubildender", "intern", "other"), ("Werkstudent", "intern", "other"), ("Assistenz der Geschäftsführung", "entry", "executive"),
    ("Office Managerin", "manager", "operations"), ("Directeur Général", "c_suite", "executive"), ("Directrice Générale", "c_suite", "executive"),
    ("Président-Directeur Général", "c_suite", "executive"), ("Gérant", "c_suite", "executive"), ("Fondateur", "founder", "executive"),
    ("Fondatrice", "founder", "executive"), ("Associé", "partner", "executive"), ("Associée", "partner", "executive"),
    ("Directeur commercial", "director", "sales"), ("Directrice marketing", "director", "marketing"), ("Directeur financier", "director", "finance"),
    ("Directeur technique", "director", "engineering"), ("Responsable des ressources humaines", "manager", "human_resources"),
    ("Chef de projet", "manager", "operations"), ("Avocat", "staff", "legal"), ("Avocate", "staff", "legal"), ("Avocat associé", "partner", "legal"),
    ("Expert-comptable", "staff", "finance"), ("Comptable", "staff", "finance"), ("Développeur", "staff", "engineering"),
    ("Ingénieur", "staff", "engineering"), ("Chargée de communication", "staff", "marketing"), ("Commercial", "staff", "sales"),
    ("Stagiaire", "intern", "other"), ("Vigneron", "staff", "operations"), ("Chef de cave", "head", "operations"),
    ("Director General", "c_suite", "executive"), ("Directora General", "c_suite", "executive"), ("Socio Director", "partner", "executive"),
    ("Socio", "partner", "executive"), ("Socia", "partner", "executive"), ("Fundador", "founder", "executive"), ("Fundadora", "founder", "executive"),
    ("Director Comercial", "director", "sales"), ("Directora de Marketing", "director", "marketing"), ("Director Financiero", "director", "finance"),
    ("Jefe de Proyecto", "manager", "operations"), ("Abogado", "staff", "legal"), ("Abogada", "staff", "legal"), ("Asociado", "entry", "legal"),
    ("Contador", "staff", "finance"), ("Desarrollador", "staff", "engineering"), ("Enólogo", "senior", "operations"),
    ("Gerente", "manager", "operations"), ("Gerente General", "c_suite", "executive"), ("Consejero Delegado", "c_suite", "executive"),
    ("Becario", "intern", "other"), ("Amministratore Delegato", "c_suite", "executive"), ("Presidente", "c_suite", "executive"),
    ("Fondatore", "founder", "executive"), ("Avvocato", "staff", "legal"), ("Socio fondatore", "founder", "executive"),
    ("Responsabile commerciale", "manager", "sales"), ("Commercialista", "staff", "finance"), ("Diretor Geral", "c_suite", "executive"),
    ("Diretora Executiva", "c_suite", "executive"), ("Advogado", "staff", "legal"), ("Advogada", "staff", "legal"), ("Sócio", "partner", "executive"),
    ("Sócia", "partner", "executive"), ("Engenheiro", "staff", "engineering"), ("Gerente de Projetos", "manager", "operations"),
    ("Directeur-eigenaar", "owner", "executive"), ("Algemeen directeur", "c_suite", "executive"), ("Oprichter", "founder", "executive"),
    ("Eigenaar", "owner", "executive"), ("Advocaat", "staff", "legal"), ("Accountmanager", "staff", "sales"),
    ("Projectleider", "manager", "operations"), ("Verkställande direktör", "c_suite", "executive"), ("VD", "c_suite", "executive"),
    ("Grundare", "founder", "executive"), ("Administrerende direktør", "c_suite", "executive"), ("Daglig leder", "c_suite", "executive"),
    ("Toimitusjohtaja", "c_suite", "executive"), ("Perustaja", "founder", "executive"), ("Partner og advokat", "partner", "legal"),
    ("Udvikler", "staff", "engineering"), ("Utvecklare", "staff", "engineering"), ("Konsult", "staff", "operations"),
    ("Rådgiver", "staff", "operations"), ("Säljchef", "head", "sales"),
];

/// labelledTitles(): every area at every level, every role at every level, and the hand-written extras (the first
/// title of each lower-case spelling wins).
pub fn labelled_titles() -> Vec<TitleLabel> {
    let mut out: Vec<TitleLabel> = vec![];
    let mut seen: HashSet<String> = HashSet::new();
    let mut add = |title: String, seniority: &'static str, department: &'static str| {
        if seen.insert(lower(&title)) {
            out.push(TitleLabel { title, seniority, department });
        }
    };
    for (t, s, d) in EXTRA {
        add(t.to_string(), s, d);
    }
    for v in VOCAB {
        let d = v.dept;
        for c in v.chiefs {
            add(c.to_string(), "c_suite", d);
        }
        for a in v.areas {
            add(format!("VP of {a}"), "vp", d);
            add(format!("Vice President, {a}"), "vp", d);
            add(format!("SVP {a}"), "vp", d);
            add(format!("EVP, {a}"), "vp", d);
            add(format!("Head of {a}"), "head", d);
            add(format!("Global Head of {a}"), "head", d);
            add(format!("{a} Director"), "director", d);
            add(format!("Director of {a}"), "director", d);
            add(format!("Senior Director, {a}"), "director", d);
            add(format!("Associate Director, {a}"), "director", d);
            add(format!("{a} Manager"), "manager", d);
            add(format!("Senior {a} Manager"), "manager", d);
            add(format!("{a} Team Lead"), "manager", d);
            add(format!("{a} Supervisor"), "manager", d);
            add(format!("{a} Lead"), "senior", d);
            add(format!("{a} Specialist"), "staff", d);
            add(format!("{a} Coordinator"), "entry", d);
            add(format!("{a} Assistant"), "entry", d);
            add(format!("{a} Associate"), "entry", d);
            add(format!("{a} Intern"), "intern", d);
            add(format!("{a} Officer"), "staff", d);
            add(format!("{a} Executive"), "staff", d);
        }
        for r in v.roles {
            let base = seniority_of_title(r).unwrap_or("staff");
            add(r.to_string(), if matches!(base, "manager" | "senior" | "entry") { base } else { "staff" }, d);
            add(format!("Senior {r}"), "senior", d);
            add(format!("Lead {r}"), "senior", d);
            add(format!("Principal {r}"), "senior", d);
            add(format!("Junior {r}"), "entry", d);
            add(format!("Trainee {r}"), "intern", d);
            add(format!("{r} II"), "staff", d);
            add(format!("Head {r}"), "head", d);
        }
    }
    out
}

/// One description per standard industry: its name, group and spellings (industryDescriptions()).
#[derive(Clone, Debug, PartialEq)]
pub struct IndustryText {
    pub name: String,
    pub text: String,
}

pub fn industry_descriptions() -> Vec<IndustryText> {
    let t = tables();
    // INDUSTRY_KEYS in insertion order.
    let mut keys: Vec<(String, String)> = vec![];
    let mut has: HashSet<String> = HashSet::new();
    for (name, syns) in &t.industry_table {
        let n = trim(name).to_string();
        for s in std::iter::once(&n).chain(syns) {
            let k = norm(s);
            for k in [k.clone(), singular(&k)] {
                if !k.is_empty() && has.insert(k.clone()) {
                    keys.push((k, n.clone()));
                }
            }
        }
    }
    let mut syns: HashMap<String, Vec<String>> = HashMap::new();
    for (key, name) in &keys {
        let list = syns.entry(name.clone()).or_default();
        if *key != lower(name) && !list.contains(key) {
            list.push(key.clone());
        }
    }
    t.industries
        .iter()
        .map(|(name, group)| {
            let all = syns.get(name).cloned().unwrap_or_default();
            let s: Vec<&String> = all.iter().filter(|k| !all.contains(&format!("{k}s"))).take(12).collect();
            let text = if s.is_empty() { format!("{name} ({group})") } else { format!("{name} ({group}): {}", s.iter().map(|x| x.as_str()).collect::<Vec<_>>().join(", ")) };
            IndustryText { name: name.clone(), text }
        })
        .collect()
}

/// A neighbour: its index in the matrix and the dot product (unit vectors: the cosine).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Neighbour {
    pub index: usize,
    pub score: f64,
}

/// The dot product in f64, as vectors.ts sums it. Each f32 product is exact in f64; eight running sums instead of
/// one let the compiler use NEON's two-lane f64 multiply-adds (one long chain of dependent adds can't be vectorised
/// without changing the result), which only reorders the additions: at most ~5e-16 from the one-sum order. About 2.8x
/// faster on an M5 Pro for e5's 384 numbers (6M dot products: 0.95 s → 0.33 s; 3.5x on a busy Mac), and `nearest`
/// runs it against every labelled title for each new title the AI clean-up sees.
pub fn dot(a: &[f32], b: &[f32]) -> f64 {
    let n = a.len().min(b.len());
    let (a, b) = (&a[..n], &b[..n]);
    let mut s = [0f64; 8];
    let ((ca, ra), (cb, rb)) = (a.as_chunks::<8>(), b.as_chunks::<8>());
    for (x, y) in ca.iter().zip(cb) {
        for ((acc, &x), &y) in s.iter_mut().zip(x).zip(y) {
            *acc += x as f64 * y as f64;
        }
    }
    let mut total = ((s[0] + s[4]) + (s[1] + s[5])) + ((s[2] + s[6]) + (s[3] + s[7]));
    for (x, y) in ra.iter().zip(rb) {
        total += *x as f64 * *y as f64;
    }
    total
}

/// The k nearest rows of `matrix` to `v`, best first (vectors.ts nearest(): an earlier row wins a tie).
pub fn nearest(v: &[f32], matrix: &[Vec<f32>], k: usize) -> Vec<Neighbour> {
    let mut top: Vec<Neighbour> = vec![];
    for (i, row) in matrix.iter().enumerate() {
        let score = dot(v, row);
        if top.len() < k || top.last().is_some_and(|l| score > l.score) {
            top.push(Neighbour { index: i, score });
            top.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
            if top.len() > k {
                top.pop();
            }
        }
    }
    top
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dot_matches_the_one_sum_order() {
        let mut seed = 7u32;
        let mut r = || {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed as f32 / u32::MAX as f32 - 0.5
        };
        for n in [0, 1, 7, 8, 9, 383, 384, 385] {
            let a: Vec<f32> = (0..n).map(|_| r()).collect();
            let b: Vec<f32> = (0..n).map(|_| r()).collect();
            let plain: f64 = a.iter().zip(&b).map(|(x, y)| *x as f64 * *y as f64).sum();
            assert!((dot(&a, &b) - plain).abs() < 1e-12, "n={n}");
        }
        // Different lengths: the shorter one counts, as zip did.
        assert_eq!(dot(&[1.0, 2.0, 3.0], &[1.0, 1.0]), 3.0);
    }

    #[test]
    fn nearest_keeps_the_earlier_row_on_a_tie() {
        let m = vec![vec![1.0, 0.0], vec![1.0, 0.0], vec![0.0, 1.0]];
        let top = nearest(&[1.0, 0.0], &m, 2);
        assert_eq!(top.iter().map(|n| n.index).collect::<Vec<_>>(), vec![0, 1]);
    }
}
