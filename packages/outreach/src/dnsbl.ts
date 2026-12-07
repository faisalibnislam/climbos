// DNS blocklist checks for sending domains and mail-server IPs.
//
// Owner's decision (2026-12-07, docs/gaps-2026-12.md G27): free public lists
// that allow low-volume free use; no Spamhaus (its public mirrors are
// non-commercial only, https://www.spamhaus.org/blocklists/dnsbl-fair-use-policy/,
// and the paid Data Query Service was declined). Admin › Outreach engine keeps
// the list (platform setting outreach_dnsbl_lists). The Mac app asks once a
// day per sending domain and per mailbox mail server it knows (an SMTP host),
// plus "Check now" (apps/mac/src-tauri/src/tasks/outreach/check.rs).
//
// Each list's terms, read 2026-12-07:
// - NordSpam (bl. and dbl.nordspam.com): "free of charge for both commercial
//   and non-commercial purposes"; contact them above 10,000 queries a day
//   (https://www.nordspam.com/usage/). Listed: 127.0.0.2. On.
// - SpamCop (bl.spamcop.net): free public list, no query limits stated, asks
//   for donations (https://www.spamcop.net/fom-serve/cache/291.html). Listed:
//   127.0.0.2. On.
// - PSBL and UCEPROTECT level 1: free, but their usage pages weren't read in
//   full, so they ship off until someone reads them.
// Not used: Barracuda (resolvers must be registered, otherwise everything
// looks clear), SORBS (closed in 2024), SURBL and URIBL (commercial use needs a
// feed), Abusix (needs a key).

export type BlocklistKind = "ip" | "domain";

export type BlocklistConfig = {
  /** Stable id, e.g. "nordspam_dbl". */
  id: string;
  name: string;
  kind: BlocklistKind;
  /** The zone to query. "{key}" is replaced by an access key; such lists are skipped without one. */
  zone: string;
  enabled: boolean;
  /** Where the list's terms are, and when they were last read. */
  terms_url: string;
  terms_checked?: string | null;
  /** A plain next step when listed. */
  removal_url?: string | null;
  /** Answers that mean the list refused the query (e.g. URIBL's 127.0.0.1), on top of 127.255.255.x. */
  refused?: string[];
};

/** What climbOS ships (the same as migration 20261228900000). */
export const DEFAULT_BLOCKLISTS: BlocklistConfig[] = [
  { id: "nordspam_dbl", name: "NordSpam DBL", kind: "domain", zone: "dbl.nordspam.com", enabled: true, terms_url: "https://www.nordspam.com/usage/", terms_checked: "2026-12-07", removal_url: "https://www.nordspam.com/" },
  { id: "nordspam_bl", name: "NordSpam", kind: "ip", zone: "bl.nordspam.com", enabled: true, terms_url: "https://www.nordspam.com/usage/", terms_checked: "2026-12-07", removal_url: "https://www.nordspam.com/" },
  { id: "spamcop", name: "SpamCop", kind: "ip", zone: "bl.spamcop.net", enabled: true, terms_url: "https://www.spamcop.net/fom-serve/cache/291.html", terms_checked: "2026-12-07", removal_url: "https://www.spamcop.net/bl.shtml" },
  { id: "psbl", name: "PSBL", kind: "ip", zone: "psbl.surriel.com", enabled: false, terms_url: "https://psbl.org/howto/", terms_checked: null, removal_url: "https://psbl.org/remove" },
  { id: "uceprotect_1", name: "UCEPROTECT level 1", kind: "ip", zone: "dnsbl-1.uceprotect.net", enabled: false, terms_url: "https://www.uceprotect.net/en/index.php?m=6&s=11", terms_checked: null, removal_url: "https://www.uceprotect.net/en/" },
];

/** What's wrong with a staff-edited list, or null. */
export function blocklistsProblem(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length > 20) return "Add up to 20 blocklists.";
  const ids = new Set<string>();
  for (const b of raw as Record<string, unknown>[]) {
    if (!b || typeof b.id !== "string" || !/^[a-z0-9_]{2,40}$/.test(b.id) || ids.has(b.id)) return "Each blocklist needs a unique id (letters, digits, _).";
    ids.add(b.id);
    if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 60) return "Each blocklist needs a name.";
    if (b.kind !== "ip" && b.kind !== "domain") return "A blocklist checks IP addresses or domains.";
    if (typeof b.zone !== "string" || !/^(\{key\}\.)?[a-z0-9.-]+\.[a-z]{2,}$/i.test(b.zone)) return `The zone for ${b.name} isn't a DNS name.`;
    if (typeof b.enabled !== "boolean") return "Say whether each blocklist is on.";
    if (typeof b.terms_url !== "string" || !/^https:\/\//.test(b.terms_url)) return `Link ${b.name}'s terms (https) so we can show we may use it.`;
  }
  return null;
}

/** The DNS name to look up: reversed IPv4 octets, or the domain, under the zone. Null when it can't be asked (IPv6, no key). */
export function blocklistQuery(target: string, list: BlocklistConfig, key: string | null): string | null {
  if (list.zone.includes("{key}") && !key) return null;
  const zone = list.zone.replace("{key}", key ?? "");
  if (list.kind === "ip") {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(target);
    if (!m) return null;
    return `${m[4]}.${m[3]}.${m[2]}.${m[1]}.${zone}`;
  }
  const d = target.toLowerCase().replace(/\.$/, "");
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? `${d}.${zone}` : null;
}

export type BlocklistAnswer = "listed" | "clear" | "refused";

/**
 * What an A-record answer means. 127.0.0.2 to 127.0.0.254 (and 127.0.1.x for
 * domain lists) are listings; 127.255.255.x is the operator refusing the query
 * (public resolver, over quota, bad key), which must never read as "listed".
 */
export function readBlocklistAnswer(addresses: readonly string[] | null): BlocklistAnswer {
  if (!addresses || !addresses.length) return "clear";
  if (addresses.some((a) => a.startsWith("127.255.255."))) return "refused";
  return addresses.some((a) => /^127\.0\.[01]\.\d{1,3}$/.test(a) && a !== "127.0.0.1") ? "listed" : "clear";
}

/** One list's answer: its own refusal codes first, then {@link readBlocklistAnswer}. */
export function readListAnswer(addresses: readonly string[] | null, list: Pick<BlocklistConfig, "refused">): BlocklistAnswer {
  if (addresses?.some((a) => list.refused?.includes(a))) return "refused";
  return readBlocklistAnswer(addresses);
}

/** A stored blocklist result (outreach_domains.blocklists). */
export type BlocklistResult = { id: string; name: string; kind?: BlocklistKind; target: string; mailbox?: string | null; result: BlocklistAnswer; removal_url: string | null };

/** What a blocklist result means, in a sentence for the Deliverability page. */
export function blocklistExplanation(r: BlocklistResult): string {
  const what = r.kind === "ip" ? `the mail server ${r.target}${r.mailbox ? ` (used by ${r.mailbox})` : ""}` : r.target;
  if (r.result === "listed") return `${r.name} lists ${what}. Some mail servers refuse or junk mail from listed senders. Fix what caused it (a hacked account, bad list, high bounces), then ask for removal.`;
  if (r.result === "refused") return `${r.name} wouldn't answer for ${what}. Lists often refuse lookups through public DNS servers such as 8.8.8.8 or 1.1.1.1, so this says nothing about you.`;
  return `${r.name}: ${what} isn't listed.`;
}
