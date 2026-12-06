export function scoreTone(score: number | null): "good" | "warn" | "neutral" {
  if (score === null) return "neutral";
  return score >= 70 ? "good" : score >= 45 ? "warn" : "neutral";
}

export type EmailStatus = "valid" | "risky" | "catch_all" | "invalid" | "unverified" | null;

export const EMAIL_BADGE: Record<string, { label: string; tone: "good" | "warn" | "bad" | "neutral" }> = {
  valid: { label: "Verified", tone: "good" },
  risky: { label: "Risky", tone: "warn" },
  catch_all: { label: "Catch-all", tone: "warn" },
  invalid: { label: "Invalid", tone: "bad" },
  unverified: { label: "Not verified", tone: "neutral" },
};

export const CONSENT_LABEL: Record<string, string> = {
  opted_in: "Opted in",
  legitimate_interest: "Legitimate interest",
  customer: "Customer",
  none: "No consent",
};

// Mail security gateways that never say whether a mailbox exists, so no checker can confirm an address behind them.
const PROTECTED_MAIL = /(^|\.)(mimecast\.com|pphosted\.com|ppe-hosted\.com|proofpoint\.com|barracudanetworks\.com|messagelabs\.com|iphmx\.com|mailcontrol\.com|trendmicro\.(com|eu)|sophos\.com|forcepoint\.com|fireeyecloud\.com|zixmail\.net|hornetsecurity\.com|spamtitan\.com|mailguard\.com\.au)\.?$/i;

/** The mail gateway's name when an address can't be checked because of it ("Mimecast"), else null. */
export function protectedMailGateway(check: unknown): string | null {
  const hosts = (check as { checks?: { mxHosts?: unknown } } | null)?.checks?.mxHosts;
  if (!Array.isArray(hosts)) return null;
  const hit = hosts.map(String).find((h) => PROTECTED_MAIL.test(h.trim()));
  if (!hit) return null;
  const name = hit.match(PROTECTED_MAIL)?.[2]?.split(".")[0] ?? "";
  const names: Record<string, string> = { pphosted: "Proofpoint", "ppe-hosted": "Proofpoint", iphmx: "Cisco", messagelabs: "Broadcom", mailcontrol: "Forcepoint", fireeyecloud: "Trellix", barracudanetworks: "Barracuda" };
  return names[name] ?? name.charAt(0).toUpperCase() + name.slice(1);
}

/** The badge for an address: "Can't be checked" when it sits behind a mail security gateway. */
export function emailBadge(status: string | null, check: unknown): { label: string; tone: "good" | "warn" | "bad" | "neutral"; title?: string } {
  const base = EMAIL_BADGE[status ?? "unverified"] ?? EMAIL_BADGE.unverified!;
  if ((status ?? "unverified") !== "unverified") return base;
  const gateway = protectedMailGateway(check);
  return gateway
    ? { label: "Can't be checked", tone: "neutral", title: `Their email goes through ${gateway}, which hides whether a mailbox exists, so no checker can confirm this address.` }
    : base;
}
