// Company profiles from websites and needs from job posts (feat/ai-profiles;
// docs/intelligence-reference.md section 12). Browser-safe: no Node modules.
//
// The rule for every value: it cites the page or post it came from and a short
// quote that is in that page's text. A value without a source is never kept.

/** Which step produced a value. Rules read the text literally; the others are local models. */
export type ProfileMethod = "rules" | "e5" | "gliner" | "qwen";

/** One value with where it came from: the page or post URL and a short quote from its text. */
export type SourcedItem = { value: string; url: string; quote: string };

/**
 * A profile field: its items (one for a single-value field), how sure climbOS is, which step and model made
 * it, and whether the text says it outright (`stated`, shown as "From their website") or a model read it
 * (shown as "AI-inferred").
 */
export type ProfileField = { items: SourcedItem[]; confidence: number; method: ProfileMethod; model: string | null; stated: boolean };

export const PROFILE_FIELDS = [
  "summary",
  "sells",
  "customer_types",
  "industries_served",
  "audience",
  "sizes",
  "business_model",
  "locations",
  "markets",
  "certifications",
  "languages",
] as const;
export type ProfileFieldKey = (typeof PROFILE_FIELDS)[number];

export const PROFILE_FIELD_LABEL: Record<ProfileFieldKey, string> = {
  summary: "Summary",
  sells: "What they sell",
  customer_types: "Their customers",
  industries_served: "Industries served",
  audience: "Sells to",
  sizes: "Customer sizes",
  business_model: "Business model",
  locations: "Locations",
  markets: "Markets served",
  certifications: "Certifications",
  languages: "Site languages",
};

export const BUSINESS_MODELS = [
  "manufacturer",
  "distributor_wholesaler",
  "retailer",
  "ecommerce",
  "saas",
  "software_vendor",
  "agency",
  "consultancy",
  "professional_firm",
  "it_services_msp",
  "contractor_trades",
  "clinic_practice",
  "hospitality_venue",
  "logistics_provider",
  "marketplace",
  "financial_services",
  "education_provider",
  "nonprofit",
] as const;
export type BusinessModel = (typeof BUSINESS_MODELS)[number];

export const BUSINESS_MODEL_LABEL: Record<BusinessModel, string> = {
  manufacturer: "Manufacturer",
  distributor_wholesaler: "Distributor or wholesaler",
  retailer: "Retailer",
  ecommerce: "Online shop",
  saas: "Software as a service",
  software_vendor: "Software vendor",
  agency: "Agency",
  consultancy: "Consultancy",
  professional_firm: "Professional firm",
  it_services_msp: "IT services",
  contractor_trades: "Contractor",
  clinic_practice: "Clinic or practice",
  hospitality_venue: "Hotel, restaurant or venue",
  logistics_provider: "Logistics provider",
  marketplace: "Marketplace",
  financial_services: "Financial services",
  education_provider: "Education provider",
  nonprofit: "Nonprofit",
};

export const SERVED_INDUSTRIES = [
  "manufacturing",
  "retail_ecommerce",
  "professional_services",
  "healthcare",
  "finance_insurance",
  "logistics_transport",
  "construction_property",
  "hospitality_leisure",
  "technology_software",
  "education",
  "public_sector",
  "energy_utilities",
  "nonprofit",
  "automotive",
  "agriculture_food",
  "media_entertainment",
] as const;
export type ServedIndustry = (typeof SERVED_INDUSTRIES)[number];

export const SERVED_INDUSTRY_LABEL: Record<ServedIndustry, string> = {
  manufacturing: "Manufacturing",
  retail_ecommerce: "Retail and e-commerce",
  professional_services: "Professional services",
  healthcare: "Healthcare",
  finance_insurance: "Finance and insurance",
  logistics_transport: "Logistics and transport",
  construction_property: "Construction and property",
  hospitality_leisure: "Hospitality and leisure",
  technology_software: "Technology and software",
  education: "Education and training",
  public_sector: "Public sector",
  energy_utilities: "Energy and utilities",
  nonprofit: "Nonprofits",
  automotive: "Automotive",
  agriculture_food: "Agriculture and food",
  media_entertainment: "Media and entertainment",
};

export const CUSTOMER_SIZES = ["small", "mid_market", "enterprise", "consumers", "public_bodies"] as const;
export type CustomerSize = (typeof CUSTOMER_SIZES)[number];
export const CUSTOMER_SIZE_LABEL: Record<CustomerSize, string> = {
  small: "Small businesses",
  mid_market: "Mid-sized companies",
  enterprise: "Large enterprises",
  consumers: "Consumers",
  public_bodies: "Public bodies",
};

export const AUDIENCE_LABEL: Record<string, string> = { b2b: "Businesses (B2B)", b2c: "Consumers (B2C)", both: "Businesses and consumers" };

/** What kind of page a profile page is (by its link text or path). */
export type ProfilePageKind = "home" | "about" | "products" | "services" | "solutions" | "industries" | "customers" | "locations" | "contact" | "certifications" | "other";

/** One page as the profile steps read it. */
export type ProfilePage = {
  url: string;
  kind: ProfilePageKind;
  /** Readable lines (navigation, header, footer and forms left out). */
  lines: string[];
  /** h1-h6, strong and b texts, in order. */
  headings: string[];
  /** The footer's lines (left out of `lines`; certifications and badges often sit there). */
  footer?: string[];
  title: string | null;
  description: string | null;
  /** The <html lang> value and the hreflang alternates the page links. */
  lang: string | null;
  hreflang: string[];
  /** A postal address found on the page (extract.ts), with the line it came from. */
  address: string | null;
};

/** The profile stored on companies.profile and as the public fact `site_profile`. */
export type CompanyProfile = {
  version: string;
  at: string;
  url: string;
  pages: { url: string; kind: ProfilePageKind }[];
  fields: Partial<Record<ProfileFieldKey, ProfileField>>;
  /** Fields found but held back because their step didn't pass the quality gate (not shown, not used). */
  held: ProfileFieldKey[];
  /** The model tier that ran ("rules" when no model was available). */
  tier: string;
  ms: number;
};

/** The text other features read (fit score, topics, offer matching): business model, what they sell, who to. */
export type ProfileMatch = { businessModel: string | null; industriesServed: string[]; sells: string[]; customerTypes: string[]; summary: string | null };
