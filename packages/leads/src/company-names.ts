// Comparing company names across sources: "Smile Dental Ltd" on a register,
// "Smile Dental" on the website, "smiledental.co.uk" as the domain.

const SUFFIXES = new Set([
  "ltd", "limited", "plc", "llp", "lp", "llc", "inc", "incorporated", "corp", "corporation", "co", "company",
  "the", "sa", "nv", "ag", "gmbh", "bv", "pty", "cic", "uk",
]);

/** "The Smile Dental Co. Ltd" -> "smile dental". "APPLE INC /CA/" -> "apple". */
export function normaliseCompanyName(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\/[a-z]{2,3}\/?\s*$/, " ") // EDGAR state tags: "/DE/"
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w && !SUFFIXES.has(w))
    .join(" ");
}

function bigrams(s: string): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** 0 to 1: 1 for the same normalised name, else the Dice score of their letter pairs. */
export function nameSimilarity(a: string, b: string): number {
  const x = normaliseCompanyName(a).replace(/ /g, "");
  const y = normaliseCompanyName(b).replace(/ /g, "");
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const bx = bigrams(x);
  const by = bigrams(y);
  let both = 0;
  for (const [g, n] of bx) both += Math.min(n, by.get(g) ?? 0);
  return (2 * both) / (x.length - 1 + (y.length - 1));
}

/** "www.smile-dental.co.uk" -> "smiledental". */
export function domainLabel(domain: string): string {
  const host = domain.toLowerCase().replace(/^www\./, "");
  return (host.split(".")[0] ?? "").replace(/[^a-z0-9]/g, "");
}

/** 1 when the domain spells the name ("smiledental" ~ "Smile Dental Ltd"), 0.5 when one contains the other. */
export function domainMatchesName(domain: string | null | undefined, name: string): number {
  if (!domain) return 0;
  const label = domainLabel(domain);
  const n = normaliseCompanyName(name).replace(/ /g, "");
  if (!label || !n) return 0;
  if (label === n) return 1;
  if (label.length >= 5 && n.length >= 5 && (label.includes(n) || n.includes(label))) return 0.5;
  return 0;
}
