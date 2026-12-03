// Addresses that arrive in capitals ("455 STREET LANE, LEEDS LS1 4AP") shown in proper case
// ("455 Street Lane, Leeds LS1 4AP"), for display only: what's stored stays as the source sent it
// (December audit #36). Postcodes, unit numbers, state and province codes, compass points and
// "PO Box" keep their capitals. Text that already has lower-case letters is left alone.

// US states and territories, Canadian provinces, Australian states: kept only where a code goes
// (after a comma, alone or before a postcode), so "IN", "OR" and "ME" inside a street name stay words.
const REGION_CODES = new Set(
  (
    "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR GU VI AS MP " +
    "AB BC MB NB NL NS NT NU ON PE QC SK YT " +
    "NSW QLD VIC TAS ACT WA SA NT"
  ).split(" "),
);
// Always capitals wherever they are.
const ALWAYS_UPPER = new Set(["NE", "NW", "SE", "SW", "NNE", "ENE", "ESE", "SSE", "SSW", "WSW", "WNW", "NNW", "UK", "USA", "US", "GB", "UAE", "EU", "PO", "BFPO", "GPO", "II", "III", "IV", "VI", "VII", "VIII", "IX", "XI", "XII"]);
// Lower case inside a place name ("Isle of Dogs", "Stoke-on-Trent", "Stratford upon Avon").
const SMALL = new Set(["of", "and", "the", "upon", "on", "in", "by", "at", "le", "la", "les", "de", "du", "des", "sur", "en", "under", "y"]);

const hasLower = (s: string) => /\p{Ll}/u.test(s);
const hasUpper = (s: string) => /\p{Lu}/u.test(s);

/** One word without spaces: "LANE" → "Lane", "O'BRIEN" → "O'Brien", "MCDONALD" → "McDonald", "1ST" → "1st". */
function word(w: string, first: boolean, codeSpot: boolean): string {
  if (!hasUpper(w)) return w;
  const bare = w.replace(/[.,;:()]/g, "");
  if (/\d/.test(bare)) {
    // House numbers, flats and postcodes keep their capitals, but ordinals read as words.
    return /^\d+(ST|ND|RD|TH)$/.test(bare) ? w.replace(/(ST|ND|RD|TH)\b/, (m) => m.toLowerCase()) : w;
  }
  if (ALWAYS_UPPER.has(bare) || /^(?:[A-Z]\.){2,}$/.test(bare)) return w;
  if (codeSpot && REGION_CODES.has(bare)) return w;
  return w
    .split("-")
    .map((part, i) => {
      const lower = part.toLowerCase();
      if ((i > 0 || !first) && SMALL.has(lower.replace(/[.,;:()]/g, ""))) return lower;
      return lower
        .replace(/^([(]?)(\p{L})/u, (_, p: string, c: string) => p + c.toUpperCase())
        .replace(/(['’])(\p{L})(?=\p{L}{2})/gu, (_, q: string, c: string) => q + c.toUpperCase())
        .replace(/^([(]?)Mc(\p{L})(?=\p{L})/u, (_, p: string, c: string) => `${p}Mc${c.toUpperCase()}`);
    })
    .join("-");
}

/** An address in proper case when it came in capitals; otherwise exactly as given. */
export function displayAddress(raw: string | null | undefined): string {
  if (!raw) return "";
  if (hasLower(raw) || !hasUpper(raw)) return raw;
  return raw
    .split(/(,)/)
    .map((segment) => {
      if (segment === ",") return segment;
      const words = segment.split(/(\s+)/);
      const real = words.filter((x) => x.trim());
      let seen = 0;
      let sawWord = false;
      return words
        .map((w) => {
          if (!w.trim()) return w;
          const i = seen++;
          // A code sits alone in its part of the address, or just before a postcode: ", NY 10001", ", ON".
          const next = real[i + 1];
          const codeSpot = real.length === 1 || (i === real.length - 2 && !!next && /\d/.test(next)) || (i === 0 && real.length <= 3 && !!next && /\d/.test(next));
          const out = word(w, !sawWord, codeSpot);
          if (/\p{L}{2}/u.test(w) && !/\d/.test(w)) sawWord = true;
          return out;
        })
        .join("")
        // "PO BOX 12" reads "PO Box 12".
        .replace(/\b(P\.?\s?O\.?)\s+Box\b/gi, (_, po: string) => `${po.toUpperCase()} Box`);
    })
    .join("");
}
