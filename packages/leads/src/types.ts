/** Why a found business is probably not a prospect: a big chain's branch, or a public body. */
export type ProspectFlag = { kind: "chain" | "public"; reason: string };

export type Company = {
  name: string;
  website: string | null;
  domain: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  postcode: string | null;
  country: string | null;
  lat: number | null;
  lon: number | null;
  category: string | null;
  /** Set on a chain's branch or a public body: ranked last, tagged, left out of shortlists. */
  prospectFlag?: ProspectFlag | null;
  source:
    | { kind: "openstreetmap"; id: string; url: string }
    | { kind: "overture"; id: string; url: string }
    /** A US healthcare organisation in the NPPES NPI registry; id is its 10-digit NPI. */
    | { kind: "npi"; id: string; url: string }
    /** A city business licence or permit; id is "<city>/<licence>", issued the licence's issue date (YYYY-MM-DD). */
    | { kind: "licence"; id: string; url: string; issued?: string | null }
    | { kind: "website"; url: string }
    | { kind: "web"; url: string }
    /** An SEC Form D filing: id is its accession number, url its page on sec.gov. */
    | { kind: "sec_form_d"; id: string; url: string; cik: string; filed: string }
    | { kind: "manual" };
};

export type SocialNetwork = "linkedin" | "facebook" | "instagram" | "x" | "youtube" | "tiktok";

export type Tech = { name: string; category: string };

import type { AtsBoard } from "./hiring";

export type WebsiteFacts = {
  url: string;
  title: string | null;
  description: string | null;
  emails: { address: string; kind: "generic" | "personal"; foundOn: string }[];
  phones: { number: string; foundOn: string }[];
  socials: { network: SocialNetwork; url: string }[];
  people: {
    name: string;
    role: string | null;
    foundOn: string;
    email: string | null;
    linkedin: string | null;
    /** Found by a local model (stage 2b) rather than the page rules, with its confidence. */
    source?: "gliner" | "qwen";
    confidence?: number;
    /** Set by the local title model when the rules couldn't place the title: the contact level (names.ts), the department (clean/titles.ts) and how near the labelled title was. */
    seniority?: string | null;
    department?: string | null;
    titleConfidence?: number;
  }[];
  tech: Tech[];
  contactPage: string | null;
  address: string | null;
  /** Public job boards (Greenhouse, Lever, Ashby, Workable) linked or embedded on the site. */
  atsBoards?: AtsBoard[];
  /** The site's own careers and pricing pages, when it links them. */
  careersPage?: string | null;
  pricingPage?: string | null;
  /** Tools in the signal groups (tools.ts detectStack), when the shared detector read the pages. */
  tools?: DetectedToolLike[];
  /** schema.org JobPosting data found on the site (its careers page), with the page it was on. */
  jobPostings?: { url: string; jobs: { title: string; department: string | null; location: string | null; text?: string | null }[] };
  /** Pages read through a browser because scripts build them. */
  rendered?: number;
  /** The home, team and about pages' HTML, kept only for the local models while enriching (keepPages); never stored. */
  pages?: { url: string; html: string }[];
  /** What the local models added (stage 2b): top industries by meaning and a one-line summary, with their sources. */
  model?: { industries?: { name: string; score: number }[]; summary?: string | null; summarySource?: string };
};

/** A detected tool (tools.ts DetectedTool), kept structural so the browser-safe types don't import the detector. */
export type DetectedToolLike = { name: string; group: "crm" | "ecommerce" | "booking" | "analytics" | "ads" | "email" | "chat" | "hosting"; source: "climbos" | "webappanalyzer" };
