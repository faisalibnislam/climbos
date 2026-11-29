// Display names for partner values stored in lower case.
export const KIND_LABEL: Record<string, string> = { creator: "Creator", affiliate: "Affiliate", referrer: "Referrer" };
export const NETWORK_LABEL: Record<string, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  x: "X",
  linkedin: "LinkedIn",
  blog: "Blog",
};
export const STAGE_LABEL: Record<string, string> = {
  prospect: "Prospect",
  contacted: "Contacted",
  negotiating: "Negotiating",
  active: "Active",
  paused: "Paused",
  ended: "Ended",
};
export const COMMISSION_LABEL: Record<string, string> = { sale: "Sale", lead: "Lead", fee: "Fee", payout: "Payment made", adjustment: "Adjustment" };

export const label = (map: Record<string, string>, v: string | null | undefined) => (v ? (map[v] ?? v) : "");
