// Fixtures for the profile relevance gate (relevance-gate.test.ts): eight
// fixture sellers (manufacturing, agency, clinic, logistics, SaaS,
// construction, hospitality, education), each with its first profile (v1: the
// free text a team typed before) and its v2 profile, and one shared candidate
// pool of companies, signals and tenders. Labels come from each item's hidden
// truth (its real industry, country, size and the need it shows), never from
// its wording, which varies the way maps, registers and news write things.
// Every name is a fixture name; nothing is real.

import type { LegacyProfile } from "./types";

export type IndKey = "manufacturing" | "agency" | "clinic" | "logistics" | "software" | "construction" | "hospitality" | "education" | "retail" | "finance" | "legal" | "gambling";
export type Country = "GB" | "DE" | "US" | "CA" | "AU";
export type Need = "downtime" | "routes" | "noshows" | "seo" | "soc2" | "safety" | "rooms" | "enrolment" | "noise";

/** How the same industry is written by different sources (the second item onwards is what the matcher must still read). */
export const SURFACES: Record<IndKey, string[]> = {
  manufacturing: ["Manufacturing", "Metal fabrication", "Plastics manufacturer", "Machine shop", "Food production", "Industrial machinery manufacturing"],
  agency: ["Marketing agency", "Digital agency", "Advertising agency", "Web design studio", "PR firm", "SEO agency"],
  clinic: ["Dentist", "Dental clinic", "Physiotherapy clinic", "Medical practice", "Veterinary clinic", "Chiropractor"],
  logistics: ["Logistics", "Freight & haulage", "Trucking company", "Courier service", "Third-party logistics (3PL)", "Moving company"],
  software: ["Software company", "SaaS", "IT services", "App developer", "Cybersecurity firm", "Data analytics company"],
  construction: ["Construction company", "General contractor", "Roofing contractor", "Electrician", "Plumber", "Home builder"],
  hospitality: ["Hotel", "Restaurant", "Café", "Bed & breakfast", "Catering company", "Pub"],
  education: ["Primary school", "Private school", "Tutoring centre", "Language school", "College", "Training provider"],
  retail: ["Clothing store", "Online store", "Gift shop", "Furniture store", "Bookshop", "Florist"],
  finance: ["Accountant", "Insurance broker", "Bank", "Financial adviser", "Bookkeeping service", "Mortgage broker"],
  legal: ["Law firm", "Solicitors", "Notary", "Immigration lawyer", "Legal services", "Conveyancer"],
  gambling: ["Casino", "Betting shop", "Bingo hall", "Casino", "Betting shop", "Bingo hall"],
};

export const PLACES: Record<Country, { address: string; country: string }[]> = {
  GB: [{ address: "Leeds, England", country: "United Kingdom" }, { address: "Glasgow, Scotland", country: "UK" }],
  DE: [{ address: "Berlin, Germany", country: "Germany" }, { address: "München, Bayern", country: "Deutschland" }],
  US: [{ address: "Austin, TX", country: "United States" }, { address: "Columbus, Ohio", country: "USA" }],
  CA: [{ address: "Toronto, ON", country: "Canada" }, { address: "Montréal, Quebec", country: "Canada" }],
  AU: [{ address: "Sydney NSW", country: "Australia" }, { address: "Perth WA", country: "Australia" }],
};
export const COUNTRIES = Object.keys(PLACES) as Country[];
export const SIZES = [6, 35, 120, 350, 2500];

export type PoolCompany = { id: string; name: string; category: string; address: string; country: string; employees: number; truth: { ind: IndKey; surface: number; country: Country; region: number; size: number } };

/** 12 industries × 6 ways of writing them × 5 countries × 3 = 1,080 companies; size and region rotate. */
export function companyPool(): PoolCompany[] {
  const out: PoolCompany[] = [];
  let n = 0;
  for (const ind of Object.keys(SURFACES) as IndKey[]) {
    SURFACES[ind].forEach((category, surface) => {
      COUNTRIES.forEach((country, ci) => {
        for (let k = 0; k < 3; k++) {
          const region = (surface + ci + k) % 2;
          const size = SIZES[(surface + ci * 2 + k * 2) % SIZES.length]!;
          const place = PLACES[country][region]!;
          out.push({ id: `c${n}`, name: `Fixture ${ind} ${surface}${ci}${k} Ltd`, category, address: place.address, country: place.country, employees: size, truth: { ind, surface, country, region, size } });
          n += 1;
        }
      });
    });
  }
  return out;
}

/** Signal wording per need (kind, text); {c} is the company. Varied on purpose: not every one uses the seller's words. */
export const SIGNAL_TEXTS: Record<Need, [string, string][]> = {
  downtime: [["news", "{c} reports costly machine downtime on its main line"], ["hiring", "{c} is hiring a maintenance engineer to cut unplanned stoppages"], ["news", "Breakdowns halt production at {c}"]],
  routes: [["news", "{c} dispatchers still plan routes on spreadsheets"], ["hiring", "{c} is hiring a dispatcher"], ["news", "Late and missed deliveries frustrate {c} customers"]],
  noshows: [["news", "{c} loses revenue to patient no-shows"], ["hiring", "{c} is hiring a receptionist to take phone bookings"], ["expansion", "{c} opens a second clinic"]],
  seo: [["hiring", "{c} is hiring an SEO specialist"], ["news", "{c} struggles to deliver SEO for its clients"], ["news", "{c} wins three new retainer clients"]],
  soc2: [["compliance", "{c} is preparing for its first SOC 2 audit"], ["funding", "{c} raises a Series A round"], ["hiring", "{c} is hiring a security engineer"]],
  safety: [["news", "{c} fined after a site safety incident"], ["tender", "{c} publishes a tender for construction works"], ["hiring", "{c} is hiring a site manager"]],
  rooms: [["expansion", "{c} adds 40 rooms in a new wing"], ["hiring", "{c} is hiring a revenue manager"], ["news", "{c} wants to cut OTA commission on bookings"]],
  enrolment: [["expansion", "{c} opens a new campus"], ["hiring", "{c} is hiring an admissions officer"], ["news", "{c} moves enrolment online after paperwork backlog"]],
  noise: [["news", "{c} wins a regional business award"], ["news", "{c} sponsors the local football team"], ["leadership", "{c} appoints a new chief executive"], ["hiring", "{c} is hiring a pastry chef"], ["launch", "{c} launches a summer menu"], ["news", "{c} celebrates 20 years in business"]],
};

/** Each industry's own need (the one its buyers' sellers solve). */
const NEED_OF: Partial<Record<IndKey, Need>> = { manufacturing: "downtime", logistics: "routes", clinic: "noshows", agency: "seo", software: "soc2", construction: "safety", hospitality: "rooms", education: "enrolment" };

export type PoolSignal = { id: string; companyId: string; kind: string; text: string; need: Need; daysAgo: number };

/**
 * Every company gets one noise signal; buyers' industries get their own need's
 * signals (all three wordings, spread over the companies), and a fifth of
 * other companies get another industry's need, so relevance can't lean on the
 * industry alone.
 */
export function signalPool(companies: readonly PoolCompany[]): PoolSignal[] {
  const out: PoolSignal[] = [];
  const needs = Object.values(NEED_OF) as Need[];
  companies.forEach((c, i) => {
    const noise = SIGNAL_TEXTS.noise[i % SIGNAL_TEXTS.noise.length]!;
    out.push({ id: `s${out.length}`, companyId: c.id, kind: noise[0], text: noise[1].replace("{c}", c.name), need: "noise", daysAgo: (i * 7) % 60 });
    const own = NEED_OF[c.truth.ind];
    const need = own ?? (i % 5 === 0 ? needs[i % needs.length]! : null);
    if (need && (own ? i % 3 !== 2 : true)) {
      const [kind, text] = SIGNAL_TEXTS[need][i % 3]!;
      out.push({ id: `s${out.length}`, companyId: c.id, kind, text: text.replace("{c}", c.name), need, daysAgo: (i * 5) % 40 });
    }
  });
  return out;
}

export type PoolTender = { id: string; title: string; need: Need };
export const TENDERS: PoolTender[] = [
  ["Predictive maintenance for production lines to reduce downtime", "downtime"], ["Machine condition monitoring service", "downtime"], ["Planned maintenance software for the waterworks plant", "downtime"],
  ["Fleet route planning and scheduling software", "routes"], ["Delivery routing system for the council's waste vehicles", "routes"], ["Courier services framework", "routes"],
  ["Online appointment booking for community dental services", "noshows"], ["Patient reminder service to reduce missed appointments", "noshows"], ["Physiotherapy services for staff", "noshows"],
  ["SEO and website content services", "seo"], ["Digital marketing agency framework", "seo"], ["Search engine optimisation for tourism site", "seo"],
  ["SOC 2 readiness assessment", "soc2"], ["Information security audit and ISO 27001 support", "soc2"], ["Penetration testing services", "soc2"],
  ["Construction site safety management system", "safety"], ["Health and safety inspections for building works", "safety"], ["Digital site inspection forms for contractors", "safety"],
  ["Hotel revenue management consultancy", "rooms"], ["Accommodation booking platform for visitor centre", "rooms"], ["Room booking system for conference venue", "rooms"],
  ["Student enrolment and admissions system", "enrolment"], ["School management information system", "enrolment"], ["Online application portal for adult education courses", "enrolment"],
  ["Office cleaning services", "noise"], ["Supply of printer paper", "noise"], ["Grounds maintenance and grass cutting", "noise"], ["Catering for staff canteen", "noise"], ["Legal advisory panel", "noise"], ["Vehicle leasing", "noise"],
].map(([title, need], i) => ({ id: `t${i}`, title: title!, need: need as Need }));

export type Seller = {
  key: string;
  /** What it was before: the first profile's free text, and what a team usually typed as intent keywords. */
  v1: LegacyProfile & { keywords: string[] };
  /** The v2 profile. */
  v2: Record<string, unknown>;
  /** The truth: who is a buyer, and which needs it solves. */
  buyer: (c: PoolCompany["truth"]) => boolean;
  excluded: (c: PoolCompany["truth"]) => boolean;
  needs: Need[];
};

const size = (lo: number, hi: number) => (t: PoolCompany["truth"]) => t.size >= lo && t.size <= hi;

export const SELLERS: Seller[] = [
  {
    key: "manufacturing (predictive maintenance)",
    v1: { offerings: "Predictive maintenance sensors and software", customers: "factories and manufacturers", locations: ["UK", "Germany"], keywords: [] },
    v2: {
      oneLiner: "Fixture MachineCare: predictive maintenance for factories",
      icp: { industries: ["Manufacturing", "Metal fabrication", "Plastics", "Machine shop", "Industrial machinery"], countries: ["UK", "Germany"], sizes: ["51-200", "201-500"], roles: [{ title: "Maintenance Manager", seniority: "manager", department: "operations" }] },
      pains: ["machine downtime", "unplanned stoppages", "breakdowns", "maintenance"],
      triggers: [{ kind: "hiring", words: ["maintenance"] }],
      exclusions: { industries: ["Food production"] },
    },
    buyer: (t) => t.ind === "manufacturing" && (t.country === "GB" || t.country === "DE") && size(51, 500)(t),
    excluded: (t) => t.ind === "manufacturing" && t.surface === 4,
    needs: ["downtime"],
  },
  {
    key: "agency (white-label SEO)",
    v1: { offerings: "White-label SEO fulfilment", customers: "agencies", locations: ["USA"], keywords: ["SEO"] },
    v2: {
      icp: { industries: ["Marketing agency", "Digital agency", "Advertising agency", "Web design", "SEO agency"], countries: ["United States"], sizes: ["11-50", "51-200"] },
      pains: ["SEO for clients", "client reporting"],
      keywords: ["SEO"],
      triggers: [{ kind: "hiring", words: ["SEO"] }],
      exclusions: { industries: ["PR firm"] },
    },
    buyer: (t) => t.ind === "agency" && t.country === "US" && size(11, 200)(t),
    excluded: (t) => t.ind === "agency" && t.surface === 4,
    needs: ["seo"],
  },
  {
    key: "clinic (online booking)",
    v1: { offerings: "Online booking and reminders", customers: "dentists, physios", locations: ["UK"], keywords: [] },
    v2: {
      icp: { industries: ["Dentist", "Dental clinic", "Physiotherapy", "Medical practice", "Chiropractor"], countries: ["UK"], sizes: ["1-10", "11-50"] },
      pains: ["no-shows", "missed appointments", "phone bookings"],
      triggers: [{ kind: "hiring", words: ["receptionist"] }, { kind: "expansion", words: ["clinic"] }],
      exclusions: { industries: ["Veterinary"] },
    },
    buyer: (t) => t.ind === "clinic" && t.country === "GB" && size(1, 50)(t),
    excluded: (t) => t.ind === "clinic" && t.surface === 4,
    needs: ["noshows"],
  },
  {
    key: "logistics (route planning)",
    v1: { offerings: "Route planning software", customers: "logistics companies", locations: ["Canada"], keywords: [] },
    v2: {
      icp: { industries: ["Logistics", "Freight", "Haulage", "Trucking", "Courier", "3PL"], countries: ["Canada"], sizes: ["51-200", "201-500"] },
      pains: ["spreadsheets", "missed deliveries", "late deliveries", "routes"],
      triggers: [{ kind: "hiring", words: ["dispatcher", "operations"] }],
      exclusions: { regions: ["Quebec"], industries: ["Moving company"] },
    },
    buyer: (t) => t.ind === "logistics" && t.country === "CA" && size(51, 500)(t),
    excluded: (t) => (t.country === "CA" && t.region === 1) || (t.ind === "logistics" && t.surface === 5),
    needs: ["routes"],
  },
  {
    key: "SaaS (SOC 2 consulting)",
    v1: { offerings: "SOC 2 compliance consulting", customers: "software startups", locations: ["US", "Canada"], keywords: ["SOC 2"] },
    v2: {
      icp: { industries: ["Software", "SaaS", "App developer", "Data analytics", "IT services"], countries: ["US", "Canada"], sizes: ["11-50", "51-200", "201-500"] },
      pains: ["SOC 2", "security audit", "security questionnaires"],
      keywords: ["SOC 2"],
      triggers: [{ kind: "compliance", words: [] }, { kind: "funding", words: [] }, { kind: "hiring", words: ["security"] }],
      exclusions: { industries: ["Cybersecurity"] },
    },
    buyer: (t) => t.ind === "software" && (t.country === "US" || t.country === "CA") && size(11, 500)(t) && t.surface !== 4,
    excluded: (t) => t.ind === "software" && t.surface === 4,
    needs: ["soc2"],
  },
  {
    key: "construction (site safety)",
    v1: { offerings: "Site safety software", customers: "builders and contractors", locations: ["Australia"], keywords: [] },
    v2: {
      icp: { industries: ["Construction", "General contractor", "Roofing", "Electrician", "Plumber", "Home builder"], countries: ["Australia"], sizes: ["11-50", "51-200", "201-500"] },
      pains: ["site safety", "safety incident", "paper forms"],
      triggers: [{ kind: "tender", words: ["construction"] }, { kind: "hiring", words: ["site manager", "safety"] }],
      exclusions: { sizes: ["1-10"] },
    },
    buyer: (t) => t.ind === "construction" && t.country === "AU" && size(11, 500)(t),
    excluded: (t) => t.size <= 10,
    needs: ["safety"],
  },
  {
    key: "hospitality (hotel revenue)",
    v1: { offerings: "Hotel revenue management", customers: "hotels", locations: ["UK"], keywords: [] },
    v2: {
      icp: { industries: ["Hotel", "Bed and breakfast"], countries: ["UK"], sizes: ["11-50", "51-200", "201-500"] },
      pains: ["empty rooms", "OTA commission", "room rates"],
      triggers: [{ kind: "expansion", words: ["rooms"] }, { kind: "hiring", words: ["revenue manager"] }],
      exclusions: { industries: ["Pub", "Restaurant"] },
    },
    buyer: (t) => t.ind === "hospitality" && (t.surface === 0 || t.surface === 3) && t.country === "GB" && size(11, 500)(t),
    excluded: (t) => t.ind === "hospitality" && (t.surface === 5 || t.surface === 1),
    needs: ["rooms"],
  },
  {
    key: "education (admissions software)",
    v1: { offerings: "Admissions and enrolment software", customers: "schools", locations: ["United States"], keywords: [] },
    v2: {
      icp: { industries: ["Private school", "Primary school", "Language school", "Tutoring", "Training provider"], countries: ["United States"], sizes: ["11-50", "51-200", "201-500"] },
      pains: ["enrolment", "admissions", "paperwork"],
      triggers: [{ kind: "expansion", words: ["campus"] }, { kind: "hiring", words: ["admissions"] }],
      exclusions: { industries: ["College"] },
    },
    buyer: (t) => t.ind === "education" && t.surface !== 4 && t.country === "US" && size(11, 500)(t),
    excluded: (t) => t.ind === "education" && t.surface === 4,
    needs: ["enrolment"],
  },
];
