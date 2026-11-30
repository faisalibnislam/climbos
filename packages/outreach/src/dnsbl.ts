// DNS blocklist checks for sending domains and mail-server IPs.
//
// Only lists whose own terms allow a commercial service to query them may be
// switched on. Staff keep the list in the admin console (platform setting
// outreach_dnsbl_lists); docs/outreach.md records each list's terms and when
// they were read. Spamhaus's public mirrors are free only for non-commercial
// use (https://www.spamhaus.org/blocklists/dnsbl-fair-use-policy/, read
// 2026-11-30), so Spamhaus is queried only through its Data Query Service,
// with a key staff add (a paid subscription for a commercial service).

export type BlocklistKind = "ip" | "domain";

export type BlocklistConfig = {
  /** Stable id, e.g. "spamhaus_zen". */
  id: string;
  name: string;
  kind: BlocklistKind;
  /** The zone to query. "{key}" is replaced by the DQS key; such lists are skipped without one. */
  zone: string;
  enabled: boolean;
  /** Where the list's terms are, and when staff last read them. */
  terms_url: string;
  terms_checked?: string | null;
  /** A plain next step when listed. */
  removal_url?: string | null;
};

/** What climbOS ships: Spamhaus through DQS only, off until staff add a key and switch it on. */
export const DEFAULT_BLOCKLISTS: BlocklistConfig[] = [
  // verify: DQS zone names and return codes against Spamhaus's DQS technical docs before switching on.
  { id: "spamhaus_zen", name: "Spamhaus ZEN", kind: "ip", zone: "{key}.zen.dq.spamhaus.net", enabled: false, terms_url: "https://www.spamhaus.org/blocklists/dnsbl-fair-use-policy/", terms_checked: "2026-11-30", removal_url: "https://check.spamhaus.org/" },
  { id: "spamhaus_dbl", name: "Spamhaus DBL", kind: "domain", zone: "{key}.dbl.dq.spamhaus.net", enabled: false, terms_url: "https://www.spamhaus.org/blocklists/dnsbl-fair-use-policy/", terms_checked: "2026-11-30", removal_url: "https://check.spamhaus.org/" },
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
