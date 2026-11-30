// Clean-up rules for any text value in an imported contact file: invisible
// characters, placeholder values ("N/A", "-", "null"), text garbled by a
// wrong encoding ("JosÃ©" for "José") and an accent-insensitive key for
// matching. Pure functions; the Mac app's DuckDB import applies the same
// rules from these lists (apps/mac/src/engine/directory/normalise.ts).

/**
 * Characters that are never wanted in a value: C0 controls other than tab and
 * line breaks, zero-width spaces and joiners, direction marks and the
 * byte-order mark. C1 controls (U+0080–U+009F) and the soft hyphen are left
 * for repairText(), as fixMojibake() needs them to undo Windows-1252 garbling
 * ("í" garbled is "Ã" and a soft hyphen). A RE2-compatible class: DuckDB
 * uses the same source.
 */
export const INVISIBLE_CLASS = String.raw`[\x{0000}-\x{0008}\x{000B}\x{000C}\x{000E}-\x{001F}\x{007F}\x{200B}-\x{200F}\x{202A}-\x{202E}\x{2060}-\x{2064}\x{FEFF}]`;
const INVISIBLE = new RegExp(INVISIBLE_CLASS.replace(/\\x\{([0-9A-F]+)\}/g, "\\u{$1}"), "gu");
const C1 = /[\u0080-\u009F\u00AD]/g;
/** Every kind of space, as directory.ts's cut() and DuckDB's cut() treat them. */
const WS = /\s+/g;

/**
 * Values that mean "nothing here" in any column. Compared after trimming and
 * lowercasing. "na" is left out for name columns (Na is a surname): see JUNK_ANY.
 */
export const JUNK_STRICT: readonly string[] = [
  "n/a", "n.a.", "n.a", "#n/a", "-", "--", "---", "—", "–", "_", "none", "(none)", "[none]", "null", "nil", "unknown", "unk",
  ".", "..", "...", "?", "??", "???", "not available", "not applicable", "undefined", "blank", "(blank)", "empty", "tbd", "tba",
  "#value!", "#ref!", "#name?", "nan", "no data", "nodata", "not provided", "not specified", "unspecified", "do not use",
];
/** Values that are someone typing to fill a box. Empty in most columns; in a name column they mark the row as test data. */
export const PLACEHOLDER_VALUES: readonly string[] = [
  "test", "testing", "test test", "asdf", "asdfg", "asdfgh", "asdfghjkl", "qwerty", "qwertyuiop", "zxcv", "zxcvbnm", "xxx", "xxxx",
  "xxxxx", "xx", "zzz", "aaa", "aaaa", "abc", "abcd", "abc123", "123", "1234", "12345", "sample", "dummy", "fake", "placeholder",
  "lorem ipsum", "lorem", "ipsum", "foo", "foobar",
];
/** Every column but names: both lists and "na". */
export const JUNK_ANY: readonly string[] = [...JUNK_STRICT, "na", ...PLACEHOLDER_VALUES];
const JUNK_ANY_SET = new Set(JUNK_ANY);
const JUNK_STRICT_SET = new Set(JUNK_STRICT);

/**
 * The first step for every value, the same as DuckDB's field() macro: drop
 * invisible characters, trim, and treat placeholder values as empty.
 * `strict` keeps "na" and the typed placeholders (name columns).
 */
export function tidyField(raw: string | null | undefined, strict = false): string | null {
  if (raw == null) return null;
  const t = raw.replace(INVISIBLE, "").trim();
  if (!t) return null;
  if (t.length <= 20 && (strict ? JUNK_STRICT_SET : JUNK_ANY_SET).has(t.toLowerCase())) return null;
  return t;
}

/** True when a value is one of the placeholder values tidyField() empties (not when it is only blank or invisible). */
export function isJunkValue(raw: string | null | undefined, strict = false): boolean {
  if (raw == null) return false;
  const t = raw.replace(INVISIBLE, "").trim();
  return !!t && t.length <= 20 && (strict ? JUNK_STRICT_SET : JUNK_ANY_SET).has(t.toLowerCase());
}

/** Whitespace collapsed to single spaces and cut to n characters, as directory.ts's cut(). */
export function collapse(s: string | null | undefined, n: number): string | null {
  const t = s?.replace(WS, " ").trim();
  return t ? t.slice(0, n) : null;
}

// Windows-1252's 0x80–0x9F block, by Unicode character.
const CP1252: Record<string, number> = {
  "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86, "‡": 0x87, "ˆ": 0x88, "‰": 0x89, "Š": 0x8a, "‹": 0x8b,
  "Œ": 0x8c, "Ž": 0x8e, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "˜": 0x98, "™": 0x99,
  "š": 0x9a, "›": 0x9b, "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f,
};
const CONT = String.raw`[\x{0080}-\x{00BF}\x{0152}\x{0153}\x{0160}\x{0161}\x{0178}\x{017D}\x{017E}\x{0192}\x{02C6}\x{02DC}\x{2013}\x{2014}\x{2018}-\x{201E}\x{2020}-\x{2022}\x{2026}\x{2030}\x{2039}\x{203A}\x{20AC}\x{2122}]`;
/** Text that looks like UTF-8 read as Windows-1252 or Latin-1: a lead byte (Â–ß, à–ï, ð–ô) then its continuation bytes. RE2 syntax. */
export const MOJIBAKE_HINT = `[\\x{00C2}-\\x{00DF}]${CONT}|[\\x{00E0}-\\x{00EF}]${CONT}{2}|[\\x{00F0}-\\x{00F4}]${CONT}{3}`;
const toJs = (p: string) => p.replace(/\\x\{([0-9A-F]+)\}/g, "\\u{$1}");
const MOJIBAKE = new RegExp(toJs(MOJIBAKE_HINT), "u");
const MOJIBAKE_RUN = new RegExp(`(?:${toJs(MOJIBAKE_HINT)})+`, "gu");
const utf8 = new TextDecoder("utf-8", { fatal: true });

function undoOnce(s: string): string | null {
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const code = ch.charCodeAt(0);
    if (code <= 0xff) bytes[i] = code;
    else if (CP1252[ch] !== undefined) bytes[i] = CP1252[ch]!;
    else return null;
  }
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * "JosÃ© MÃ¼ller" -> "José Müller", "Itâ€™s" -> "It’s": undoes UTF-8 text read
 * as Windows-1252 (or Latin-1), each garbled run on its own (twice at most,
 * for text garbled twice). Runs that don't decode cleanly are left as they are.
 */
export function fixMojibake(s: string): string {
  let out = s;
  for (let k = 0; k < 2 && MOJIBAKE.test(out); k++) {
    const next = out.replace(MOJIBAKE_RUN, (run) => undoOnce(run) ?? run);
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Mojibake undone, NFC, C1 controls removed and whitespace collapsed. `changed` says whether the text itself changed (not only spacing). */
export function repairText(s: string): { text: string; changed: boolean } {
  const fixed = fixMojibake(s).normalize("NFC").replace(C1, "");
  return { text: fixed.replace(WS, " ").trim(), changed: fixed !== s };
}

/**
 * An accent- and spelling-insensitive key for matching names and companies:
 * José = Jose, Müller = Muller = Mueller, Ærø = Aero. Letters and digits only,
 * words kept apart by one space. Built the same way as DuckDB's match_key().
 */
export function matchKey(s: string | null | undefined): string | null {
  if (!s) return null;
  const k = s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/æ/g, "ae")
    .replace(/œ/g, "oe")
    .replace(/ø/g, "o")
    .replace(/ł/g, "l")
    .replace(/đ/g, "d")
    .replace(/þ/g, "th")
    .replace(/ı/g, "i")
    // German spellings without umlauts: Mueller = Müller, Schroeder = Schröder (before a consonant, so Doe, Joe and Joe's stay).
    .replace(/([a-z])ue([b-df-hj-np-rtv-z]|s[a-z])/g, "$1u$2")
    .replace(/([a-z])oe([b-df-hj-np-rtv-z]|s[a-z])/g, "$1o$2")
    .replace(/([a-z])ae([b-df-hj-np-rtv-z]|s[a-z])/g, "$1a$2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return k || null;
}

/** True when a value has letters and every one of them is upper case (or every one lower case). */
export function isSingleCase(s: string): boolean {
  const up = s.toUpperCase();
  const low = s.toLowerCase();
  return up !== low && (s === up || s === low);
}
