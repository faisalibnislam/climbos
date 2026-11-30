// A date column in a CSV uploaded for a run (last visit, last order, sign-up),
// read into { email: YYYY-MM-DD } for Journeys recipes (remind-clients-to-rebook
// times each reminder from it). Pure, so it's tested on its own.

/** Header names that hold the date climbOS times things from. */
export const DATE_COLUMN = /\b(last[ _-]?(visit|visited|appointment|booking|order|ordered|purchase|seen)|visit(ed)?[ _-]?(date|on)|appointment[ _-]?date|order[ _-]?date|signed[ _-]?up|sign[ _-]?up([ _-]?date)?|joined|date)\b/i;

const iso = (y: number, m: number, d: number): string | null => {
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};

/**
 * Reads one date. Numeric day/month dates are read day first unless the file
 * shows otherwise (`order`), since climbOS can't know the owner's locale.
 */
export function readDate(raw: string | undefined, order: "dmy" | "mdy" = "dmy"): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(s);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s);
  if (m) {
    const y = Number(m[3]!.length === 2 ? `20${m[3]}` : m[3]);
    const [a, b] = [Number(m[1]), Number(m[2])];
    return order === "mdy" ? iso(y, a, b) : iso(y, b, a);
  }
  // "Nov 3, 2026": parsed as a local date, so read it back the same way.
  const t = new Date(s);
  return Number.isNaN(t.getTime()) ? null : iso(t.getFullYear(), t.getMonth() + 1, t.getDate());
}

/** The date column (not one the importer already uses), and each row's date by email. */
export function readDateColumn(rows: string[][], usedColumns: Set<number>, emailCol: number): { column: string; dates: Record<string, string> } | null {
  const header = rows[0] ?? [];
  const col = header.findIndex((h, i) => !usedColumns.has(i) && DATE_COLUMN.test(h));
  if (col < 0 || emailCol < 0) return null;
  const body = rows.slice(1);
  // Day first unless some row can only be month first (13/… can't be a month).
  const numeric = body.map((r) => /^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}$/.exec((r[col] ?? "").trim())).filter((x): x is RegExpExecArray => !!x);
  const order = numeric.some((x) => Number(x[2]) > 12) && !numeric.some((x) => Number(x[1]) > 12) ? "mdy" : "dmy";
  const dates: Record<string, string> = {};
  for (const r of body) {
    const email = (r[emailCol] ?? "").trim().toLowerCase();
    const d = readDate(r[col], order);
    if (email.includes("@") && d) dates[email] = d;
  }
  return { column: header[col]!.slice(0, 80), dates };
}
