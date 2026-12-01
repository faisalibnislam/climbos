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

/** A technology a company uses; `source` is "dns" when its DNS records show it (else the website does). */
/** A tool or language they use; `source` says where it was seen when not on their website (DNS records, their GitHub). */
export type Tech = {
  name: string;
  category: string;
  source?: "dns" | "github";
  /** The version the page showed (tools.ts detectStack), when it showed one, with its lifecycle status and how sure the reading is. */
  version?: string;
  versionStatus?: "current" | "outdated" | "eol";
  versionConfidence?: number;
};

import type { AtsBoard } from "./hiring";

export type WebsiteFacts = {
  url: string;
  title: string | null;
  description: string | null;
  emails: { address: string; kind: "generic" | "personal"; foundOn: string }[];
  /** Numbers it publishes; after the phone check (phones.ts) `number` is E.164 with a display form and type, and invalid numbers are gone. */
  phones: { number: string; foundOn: string; display?: string; type?: "mobile" | "fixed_line" | "fixed_line_or_mobile" | "toll_free" | "voip" | "shared_cost" | "premium_rate" | "other" | null; country?: string | null }[];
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
  /** The team and about pages it links (or the team-like page listing most people), for their archived history. */
  teamPage?: string | null;
  aboutPage?: string | null;
  /** RSS or Atom feeds the home page links (<link rel="alternate">). */
  feeds?: string[];
  /** github.com links on the pages read (profiles and repositories), for finding their GitHub account. */
  githubLinks?: string[];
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
  /** The live home page couldn't be read: it didn't answer ("down") or turned the reader away ("blocked"). Not set for robots.txt refusals. */
  unreachable?: "down" | "blocked";
  /** How many of the site's pages were read (technology detection ran on each). */
  pagesRead?: number;
  /** Read from Common Crawl's copy instead of the live site (commoncrawl.ts). */
  archived?: { source: "commoncrawl"; crawl: string; crawlName: string; capturedAt: string; pages: { url: string; capturedAt: string }[]; reason: "blocked" | "down" };
};

/** A detected tool (tools.ts DetectedTool), kept structural so the browser-safe types don't import the detector. */
export type DetectedToolLike = {
  name: string;
  group: "crm" | "ecommerce" | "booking" | "analytics" | "ads" | "email" | "chat" | "hosting" | "cms" | "payments" | "cdn" | "security" | "consent" | "support" | "other";
  source: "climbos" | "webappanalyzer";
  category?: string;
  vendor?: string | null;
  evidence?: string;
  confidence?: number;
};
