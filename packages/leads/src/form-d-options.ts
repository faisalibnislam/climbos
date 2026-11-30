// The choices and wording for the Form D search, without any network code,
// so the web app's pages can use them (form-d.ts has the search itself).

export const FORM_D_ATTRIBUTION = "Source: SEC EDGAR Form D filings.";
/** Shown when SEC_USER_AGENT isn't set. */
export const FORM_D_NOT_SET_UP = "Searching for companies that recently raised money needs setting up by climbOS staff.";

/** The 50 states and DC, as EDGAR spells a business address's state. */
export const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

export type FormDIndustry = "technology" | "health_care" | "real_estate" | "financial" | "energy" | "other";

/**
 * Form D's industry groups and the industryGroupType values filed under each
 * (Form D item 4). "Pooled Investment Fund" is left out on purpose.
 */
export const FORM_D_INDUSTRIES: Record<FormDIndustry, { label: string; types: string[] }> = {
  technology: { label: "Technology", types: ["Computers", "Telecommunications", "Other Technology"] },
  health_care: { label: "Health care", types: ["Biotechnology", "Health Insurance", "Hospitals and Physicians", "Pharmaceuticals", "Other Health Care"] },
  real_estate: { label: "Real estate", types: ["Commercial", "Construction", "REITS and Finance", "Residential", "Other Real Estate"] },
  financial: { label: "Banking and financial services", types: ["Commercial Banking", "Insurance", "Investing", "Investment Banking", "Other Banking and Financial Services"] },
  energy: { label: "Energy", types: ["Coal Mining", "Electric Utilities", "Energy Conservation", "Environmental Services", "Oil and Gas", "Other Energy"] },
  other: {
    label: "Other",
    types: ["Agriculture", "Business Services", "Manufacturing", "Restaurants", "Retailing", "Airlines and Airports", "Lodging and Conventions", "Tourism and Travel Services", "Other Travel", "Other"],
  },
};

export const POOLED_FUND = "Pooled Investment Fund";
export const FORM_D_WINDOWS = [30, 90, 180] as const;
export type FormDWindow = (typeof FORM_D_WINDOWS)[number];

/** True when the User-Agent names something and gives a contact email, as the SEC asks. */
export function validSecUserAgent(ua: string | null | undefined): ua is string {
  return !!ua && ua.trim().length <= 200 && /\S+@\S+\.\S+/.test(ua) && /[A-Za-z]/.test(ua.replace(/\S+@\S+/, ""));
}
