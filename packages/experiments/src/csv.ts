// Parses pasted daily results: one row per day and variation.
//   date,variation,units,conversions[,sum,sum_squares]
// A header row is optional. Variations match by key or name, ignoring case.

export type ResultRow = { day: string; variationKey: string; units: number; conversions: number; sum: number; sumSquares: number };
export type ParsedCsv = { rows: ResultRow[]; errors: string[] };

const MAX_ROWS = 5000;

function splitLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === "," || ch === "\t" || ch === ";") {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function validDay(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function parseResultsCsv(text: string, variations: { key: string; name: string }[]): ParsedCsv {
  const rows: ResultRow[] = [];
  const errors: string[] = [];
  const lookup = new Map<string, string>();
  for (const v of variations) {
    lookup.set(v.key.toLowerCase(), v.key);
    lookup.set(v.name.toLowerCase(), v.key);
  }
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  lines.forEach((line, i) => {
    const cells = splitLine(line);
    const lineNo = i + 1;
    if (i === 0 && !validDay(cells[0] ?? "")) return; // header
    if (rows.length >= MAX_ROWS) {
      if (rows.length === MAX_ROWS && !errors.some((e) => e.startsWith("Only"))) errors.push(`Only the first ${MAX_ROWS} rows are read.`);
      return;
    }
    const [day = "", variation = "", unitsS = "", convS = "0", sumS, sqS] = cells;
    if (!validDay(day)) return void errors.push(`Line ${lineNo}: "${day}" isn't a date like 2026-11-29.`);
    const key = lookup.get(variation.toLowerCase());
    if (!key) return void errors.push(`Line ${lineNo}: no variation called "${variation}".`);
    const num = (s: string | undefined) => (s === undefined || s === "" ? 0 : Number(s.replace(/[£$€,\s]/g, "")));
    const units = num(unitsS);
    const conversions = num(convS);
    const sum = sumS === undefined || sumS === "" ? conversions : num(sumS);
    const sumSquares = sqS === undefined || sqS === "" ? (sumS === undefined || sumS === "" ? conversions : Number.NaN) : num(sqS);
    if (!Number.isInteger(units) || units < 0) return void errors.push(`Line ${lineNo}: units must be a whole number of 0 or more.`);
    if (!(conversions >= 0) || conversions > units) return void errors.push(`Line ${lineNo}: conversions must be between 0 and the number of units.`);
    if (!Number.isFinite(sum) || !(sumSquares >= 0)) return void errors.push(`Line ${lineNo}: give both sum and sum of squares for an average metric.`);
    const id = `${day}|${key}`;
    if (seen.has(id)) return void errors.push(`Line ${lineNo}: ${day} for "${variation}" appears twice.`);
    seen.add(id);
    rows.push({ day, variationKey: key, units, conversions, sum, sumSquares });
  });
  return { rows, errors };
}
