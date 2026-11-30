// Ads helpers shared by the ads pages, the campaign builder (client) and
// ads-actions.ts. Nothing here talks to an ad platform.

import {
  COUNTRIES,
  PLATFORM_OBJECTIVES,
  isAdCurrency,
  validateAudience,
  validateBudget,
  validateCreative,
  type AdPlatform,
  type Audience,
  type Creative,
  type Issue,
  type Objective,
} from "@climbos/ads";

export type CampaignStatus = "draft" | "pending" | "approved" | "live" | "paused" | "ended";

export const STATUS: Record<CampaignStatus, { label: string; tone: "neutral" | "good" | "warn" | "bad" | "info" }> = {
  draft: { label: "Draft", tone: "neutral" },
  pending: { label: "Waiting for approval", tone: "info" },
  approved: { label: "Approved, launching", tone: "info" },
  live: { label: "Live", tone: "good" },
  paused: { label: "Paused", tone: "warn" },
  ended: { label: "Ended", tone: "neutral" },
};

export const PLATFORM_LABEL: Record<AdPlatform, string> = { meta: "Meta (Facebook and Instagram)", google: "Google Search" };
export const PLATFORM_SHORT: Record<AdPlatform, string> = { meta: "Meta", google: "Google" };

/** What the builder sends to saveCampaign (as JSON in a hidden field). */
export type CampaignInput = {
  id?: string;
  adAccountId: string;
  name: string;
  objective: Objective;
  audience: Audience;
  creatives: Creative[];
  landingUrl: string;
  urlTags: string;
  dailyBudgetMinor: number;
  lifetimeCapMinor: number;
  startAt: string;
  endAt: string;
};

export type AccountOption = { id: string; platform: AdPlatform; name: string; currency: string; external_account_id: string; status: string };

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const strs = (v: unknown, maxItems: number, max: number) =>
  Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean).slice(0, maxItems) : [];
const int = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : NaN);

/** Parses the builder's JSON into a clean CampaignInput, or returns an error for people. */
export function parseCampaignInput(raw: string): CampaignInput | { error: string } {
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { error: "The form didn't arrive. Please try again." };
  }
  if (!v || typeof v !== "object") return { error: "The form didn't arrive. Please try again." };
  const a = (v.audience ?? {}) as Record<string, unknown>;
  const audience: Audience = {
    countries: strs(a.countries, 10, 2).map((c) => c.toUpperCase()).filter((c) => COUNTRIES[c]),
    ageMin: Number.isInteger(a.ageMin) ? (a.ageMin as number) : undefined,
    ageMax: Number.isInteger(a.ageMax) ? (a.ageMax as number) : undefined,
    genders: strs(a.genders, 2, 6).filter((g): g is "male" | "female" => g === "male" || g === "female"),
    keywords: Array.isArray(a.keywords)
      ? a.keywords
          .slice(0, 50)
          .map((k) => {
            const o = (k ?? {}) as Record<string, unknown>;
            const match = o.match === "exact" || o.match === "phrase" ? o.match : "broad";
            return { text: str(o.text, 80), match: match as "broad" | "phrase" | "exact" };
          })
          .filter((k) => k.text)
      : [],
  };
  const creatives: Creative[] = (Array.isArray(v.creatives) ? v.creatives : []).slice(0, 10).map((c) => {
    const o = (c ?? {}) as Record<string, unknown>;
    const out: Creative = { headlines: strs(o.headlines, 15, 300), descriptions: strs(o.descriptions, 5, 300) };
    const primary = strs(o.primaryTexts, 5, 2200);
    if (primary.length) out.primaryTexts = primary;
    const paths = Array.isArray(o.paths) ? o.paths.map((p) => str(p, 30)).slice(0, 2) : [];
    if (paths.some(Boolean)) out.paths = paths;
    const img = str(o.imageUrl, 2000);
    if (img) out.imageUrl = img;
    const cta = str(o.callToAction, 30);
    if (cta) out.callToAction = cta as Creative["callToAction"];
    return out;
  });
  const objective = str(v.objective, 20) as Objective;
  return {
    id: typeof v.id === "string" && /^[0-9a-f-]{36}$/i.test(v.id) ? v.id : undefined,
    adAccountId: str(v.adAccountId, 40),
    name: str(v.name, 120),
    objective: (["traffic", "leads", "sales", "awareness"] as const).includes(objective) ? objective : "traffic",
    audience,
    creatives,
    landingUrl: str(v.landingUrl, 2000),
    urlTags: str(v.urlTags, 500),
    dailyBudgetMinor: int(v.dailyBudgetMinor),
    lifetimeCapMinor: int(v.lifetimeCapMinor),
    startAt: str(v.startAt, 40),
    endAt: str(v.endAt, 40),
  };
}

export type CheckResult = { errors: string[]; warnings: string[] };

/** Every check climbOS runs before asking for approval; the database repeats the money rules. */
export function checkCampaign(
  input: CampaignInput,
  account: Pick<AccountOption, "platform" | "currency"> | undefined,
  monthlyCap: { minor: number; currency: string } | null,
  now = new Date(),
): CheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!account) return { errors: ["Pick an ad account."], warnings };
  if (!input.name) errors.push("Give the campaign a name.");
  if (!PLATFORM_OBJECTIVES[account.platform].includes(input.objective)) errors.push("Pick a goal this platform supports.");
  for (const i of validateAudience(account.platform, input.audience, input.objective)) errors.push(i.message);
  if (!input.creatives.length) errors.push("Write at least one ad.");
  input.creatives.forEach((c, n) => {
    for (const i of validateCreative(account.platform, c)) (i.level === "error" ? errors : warnings).push(input.creatives.length > 1 ? `Ad ${n + 1}: ${i.message}` : i.message);
  });
  if (!/^https:\/\/\S+$/.test(input.landingUrl)) errors.push("The landing page must start with https://.");
  if (!isAdCurrency(account.currency)) errors.push("climbOS can't run ads in this account's currency yet.");
  const budget: Issue[] = validateBudget({
    platform: account.platform,
    dailyBudgetMinor: input.dailyBudgetMinor,
    lifetimeCapMinor: input.lifetimeCapMinor,
    currency: account.currency,
    accountCurrency: account.currency,
    monthlyCap,
    startAt: new Date(input.startAt),
    endAt: new Date(input.endAt),
    now,
  });
  for (const i of budget) errors.push(i.message);
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)] };
}
