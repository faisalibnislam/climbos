// Ad copy limits per platform, with checks the campaign builder runs live.
//
// Google responsive search ads (https://support.google.com/google-ads/answer/7684791):
//   3-15 headlines of up to 30 characters, 2-4 descriptions of up to 90,
//   two display-URL paths of up to 15 each. Wide characters (Chinese,
//   Japanese, Korean) count as two.
// Meta link ads: Meta truncates past its recommended lengths rather than
//   refusing, so those are warnings; the hard limits are errors.
//   verify: recommended primary text 125, headline 40 (27 in some
//   placements), description 30; hard limits below are from the Ad Creative
//   reference and may have changed.

import type { AdPlatform } from "./http";

export type CopyField = "headline" | "description" | "primary_text" | "path";

export type FieldLimit = {
  /** Over this is refused. */
  max: number;
  /** Over this still runs but may be cut off. */
  recommended?: number;
  minCount: number;
  maxCount: number;
};

export const COPY_LIMITS: Record<AdPlatform, Partial<Record<CopyField, FieldLimit>>> = {
  google: {
    headline: { max: 30, minCount: 3, maxCount: 15 },
    description: { max: 90, minCount: 2, maxCount: 4 },
    path: { max: 15, minCount: 0, maxCount: 2 },
  },
  meta: {
    primary_text: { max: 2200, recommended: 125, minCount: 1, maxCount: 5 }, // verify: hard max
    headline: { max: 255, recommended: 40, minCount: 1, maxCount: 5 }, // verify: hard max
    description: { max: 255, recommended: 30, minCount: 0, maxCount: 5 }, // verify: hard max
  },
};

/**
 * Meta call-to-action types climbOS offers (a subset of Meta's list).
 * checked 2026-11-29 against https://developers.facebook.com/docs/marketing-api/reference/ad-creative-link-data-call-to-action
 */
export const META_CALL_TO_ACTIONS = ["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "BOOK_TRAVEL", "CONTACT_US", "GET_QUOTE", "SUBSCRIBE", "APPLY_NOW", "ORDER_NOW", "DOWNLOAD"] as const;
export type MetaCallToAction = (typeof META_CALL_TO_ACTIONS)[number];

/** Characters as Google Ads counts them: East Asian wide characters count twice. */
export function googleLength(text: string): number {
  let n = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const wide =
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe4f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x20000 && cp <= 0x3fffd);
    n += wide ? 2 : 1;
  }
  return n;
}

export function copyLength(platform: AdPlatform, text: string): number {
  return platform === "google" ? googleLength(text) : [...text].length;
}

/** One creative as climbOS stores it (ad_campaign_drafts.creatives). */
export type Creative = {
  headlines: string[];
  descriptions: string[];
  /** Meta only: the main text above the image. */
  primaryTexts?: string[];
  /** Google only: display URL paths. */
  paths?: string[];
  /** Meta only: an https image link, or an image hash from the ad account's library. */
  imageUrl?: string;
  imageHash?: string;
  callToAction?: MetaCallToAction;
};

export type CopyIssue = { field: CopyField | "image" | "call_to_action"; index?: number; level: "error" | "warning"; message: string };

const LABEL: Record<CopyField, string> = { headline: "Headline", description: "Description", primary_text: "Primary text", path: "Path" };
const PLURAL: Record<CopyField, string> = { headline: "headlines", description: "descriptions", primary_text: "primary texts", path: "paths" };

function checkList(platform: AdPlatform, field: CopyField, values: string[] | undefined, out: CopyIssue[]) {
  const limit = COPY_LIMITS[platform][field];
  if (!limit) {
    if (values?.some((v) => v.trim())) out.push({ field, level: "warning", message: `${platform === "google" ? "Google" : "Meta"} doesn't use ${PLURAL[field]}; they'll be ignored.` });
    return;
  }
  const list = (values ?? []).map((v) => v.trim()).filter(Boolean);
  if (list.length < limit.minCount) out.push({ field, level: "error", message: `Add at least ${limit.minCount} ${limit.minCount === 1 ? PLURAL[field].replace(/s$/, "") : PLURAL[field]}.` });
  if (list.length > limit.maxCount) out.push({ field, level: "error", message: `Use at most ${limit.maxCount} ${PLURAL[field]}.` });
  const seen = new Set<string>();
  list.forEach((v, index) => {
    const len = copyLength(platform, v);
    if (len > limit.max) out.push({ field, index, level: "error", message: `${LABEL[field]} ${index + 1} is ${len} characters; the limit is ${limit.max}.` });
    else if (limit.recommended && len > limit.recommended)
      out.push({ field, index, level: "warning", message: `${LABEL[field]} ${index + 1} is ${len} characters; over ${limit.recommended} it may be cut off.` });
    const key = v.toLowerCase();
    if (seen.has(key)) out.push({ field, index, level: platform === "google" ? "error" : "warning", message: `${LABEL[field]} ${index + 1} repeats an earlier one.` });
    seen.add(key);
    if (platform === "google" && /!.*!/.test(v)) out.push({ field, index, level: "error", message: `${LABEL[field]} ${index + 1}: Google allows at most one exclamation mark.` });
    if (platform === "google" && field === "headline" && v.includes("!")) out.push({ field, index, level: "error", message: `Headline ${index + 1}: Google doesn't allow exclamation marks in headlines.` });
    if (platform === "google" && /\b[A-Z]{5,}\b/.test(v)) out.push({ field, index, level: "warning", message: `${LABEL[field]} ${index + 1}: Google may refuse words in all capitals.` });
  });
}

/** Checks one creative against a platform's rules. */
export function validateCreative(platform: AdPlatform, c: Creative): CopyIssue[] {
  const out: CopyIssue[] = [];
  checkList(platform, "headline", c.headlines, out);
  checkList(platform, "description", c.descriptions, out);
  checkList(platform, "primary_text", c.primaryTexts, out);
  checkList(platform, "path", c.paths, out);
  if (platform === "google" && c.paths?.some((p) => /[\s/]/.test(p.trim()))) out.push({ field: "path", level: "error", message: "Paths can't contain spaces or slashes." });
  if (platform === "meta") {
    if (!c.imageUrl && !c.imageHash) out.push({ field: "image", level: "error", message: "Add an image." });
    if (c.imageUrl && !/^https:\/\/\S+$/.test(c.imageUrl)) out.push({ field: "image", level: "error", message: "The image link must start with https://." });
    if (c.callToAction && !(META_CALL_TO_ACTIONS as readonly string[]).includes(c.callToAction))
      out.push({ field: "call_to_action", level: "error", message: "Pick a button from the list." });
  }
  return out;
}

export const hasErrors = (issues: { level: string }[]) => issues.some((i) => i.level === "error");
